alter table public.students add column plan_renewed_on date;

-- Recover the original registration date only when the payment identifies this package uniquely.
with matched_renewals as (
  select s.id, (min(l.created_at) at time zone 'America/Fortaleza')::date as renewed_on
  from public.students s
  join public.ledger l on l.student_id = s.id and l.kind = 'income' and l.category = 'pagamento'
    and l.description = 'Renovação de Pilates · ' || to_char(s.plan_started_on,'DD/MM/YYYY') || ' a ' || to_char(s.plan_expires_on,'DD/MM/YYYY')
  where s.activity = 'Pilates' and s.pilates_plan in ('monthly_1','monthly_2','monthly_3')
  group by s.id
  having count(*) = 1
)
update public.students s set plan_renewed_on = r.renewed_on
from matched_renewals r where s.id = r.id;

create function public.renew_monthly_package(
  p_student_id uuid, p_plan text, p_previous_start date, p_previous_end date,
  p_start date, p_end date
) returns void
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if vitale_private.role() is null or vitale_private.role() not in ('admin','reception') then
    raise insufficient_privilege using message = 'Sem permissão para renovar o pacote.';
  end if;
  if p_start is null or p_end is null or p_end < p_start + 29 then
    raise exception 'Confira as datas da renovação.';
  end if;

  update public.students
  set plan_started_on = p_start, plan_expires_on = p_end,
      plan_renewed_on = (now() at time zone 'America/Fortaleza')::date
  where id = p_student_id and active and activity = 'Pilates'
    and pilates_plan in ('monthly_1','monthly_2','monthly_3') and pilates_plan = p_plan
    and plan_started_on is not distinct from p_previous_start
    and plan_expires_on is not distinct from p_previous_end
    and (plan_started_on, plan_expires_on) is distinct from (p_start, p_end);
  if not found then
    raise exception 'A vigência já está cadastrada ou o pacote foi alterado. Atualize a página e confira.';
  end if;

end;
$$;

revoke all on function public.renew_monthly_package(uuid,text,date,date,date,date) from public, anon;
grant execute on function public.renew_monthly_package(uuid,text,date,date,date,date) to authenticated;

create or replace function public.renew_monthly_package_with_payment(
  p_student_id uuid, p_plan text, p_previous_start date, p_previous_end date,
  p_start date, p_end date, p_amount numeric, p_method text,
  p_paid_on date, p_installments integer, p_competence_month date
) returns void
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if p_start is null or p_end is null or p_end < p_start + 29
     or p_amount is null or not (p_amount between 0.01 and 9999999999.99)
     or p_amount <> round(p_amount, 2)
     or p_method is null or p_method not in ('Pix','Dinheiro','Cartão','Transferência','Boleto')
     or p_paid_on is null or p_paid_on > (now() at time zone 'America/Fortaleza')::date
     or p_competence_month is null or extract(day from p_competence_month)<>1
     or p_installments is null or p_installments not between 1 and 24
     or (p_method <> 'Cartão' and p_installments <> 1) then
    raise exception 'Confira as datas da renovação e os dados do pagamento.';
  end if;

  perform public.renew_monthly_package(p_student_id, p_plan, p_previous_start, p_previous_end, p_start, p_end);

  insert into public.ledger (kind, category, student_id, description, amount, method, paid_on, installments, competence_month)
  values ('income', 'pagamento', p_student_id,
    'Renovação de Pilates · ' || to_char(p_start,'DD/MM/YYYY') || ' a ' || to_char(p_end,'DD/MM/YYYY'),
    p_amount, p_method, p_paid_on, p_installments, p_competence_month);
end;
$$;

