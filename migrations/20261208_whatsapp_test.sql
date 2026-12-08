create table if not exists public.vitale_whatsapp_test_messages (
  message_id text primary key,
  received_at timestamptz not null default now()
);

create table if not exists public.vitale_whatsapp_test_conversations (
  phone text primary key,
  last_message_at timestamptz not null,
  handed_off boolean not null
);

alter table public.vitale_whatsapp_test_messages enable row level security;
alter table public.vitale_whatsapp_test_conversations enable row level security;
revoke all on public.vitale_whatsapp_test_messages, public.vitale_whatsapp_test_conversations
  from public, anon, authenticated;

create or replace function public.claim_vitale_whatsapp_reply(p_message text, p_phone text, p_choice integer)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  previous public.vitale_whatsapp_test_conversations%rowtype;
begin
  if p_choice is null or p_choice not between 0 and 3 or p_phone is null or p_phone !~ '^55[0-9]{10,11}$' then
    raise exception 'Invalid WhatsApp test input';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('vitale_whatsapp_test:' || p_phone, 0));
  delete from public.vitale_whatsapp_test_messages where received_at < now() - interval '7 days';
  insert into public.vitale_whatsapp_test_messages(message_id) values (p_message) on conflict do nothing;
  if not found then return null; end if;

  select * into previous from public.vitale_whatsapp_test_conversations where phone = p_phone;
  insert into public.vitale_whatsapp_test_conversations(phone, last_message_at, handed_off)
    values (p_phone, now(), p_choice > 0)
    on conflict (phone) do update set last_message_at = excluded.last_message_at,
      handed_off = excluded.handed_off or (
        previous.handed_off and previous.last_message_at > now() - interval '24 hours'
      );

  if previous.last_message_at > now() - interval '24 hours' then
    if previous.handed_off or p_choice = 0 then return null; end if;
  end if;
  return p_choice;
end;
$$;

revoke all on function public.claim_vitale_whatsapp_reply(text, text, integer) from public, anon, authenticated;
grant execute on function public.claim_vitale_whatsapp_reply(text, text, integer) to service_role;
