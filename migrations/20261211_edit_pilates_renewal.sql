create function public.edit_pilates_renewal(
  p_student_id uuid, p_plan text, p_previous_start date, p_previous_end date,
  p_start date, p_end date, p_payment jsonb, p_amount numeric, p_method text,
  p_paid_on date, p_installments integer, p_competence_month date
) returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  previous_description text;
  new_description text;
  payment_id uuid;
begin
  if vitale_private.role() is distinct from 'admin' then
    raise insufficient_privilege using message = 'Somente administradores podem editar o lançamento.';
  end if;

  if p_previous_start is null or p_previous_end is null
     or p_start is null or p_end is null or p_end < p_start + 29
     or p_amount is null or not (p_amount between 0.01 and 9999999999.99)
     or p_amount <> round(p_amount, 2)
     or p_method is null or p_method not in ('Pix','Dinheiro','Cartão','Transferência','Boleto')
     or p_paid_on is null or p_paid_on > (now() at time zone 'America/Fortaleza')::date
     or p_competence_month is null or extract(day from p_competence_month) <> 1
     or p_installments is null or p_installments not between 1 and 24
     or (p_method <> 'Cartão' and p_installments <> 1) then
    raise exception 'Confira as datas do pacote e os dados do pagamento.';
  end if;

  perform 1 from public.students
  where id = p_student_id and active and activity = 'Pilates'
    and pilates_plan in ('monthly_1','monthly_2','monthly_3') and pilates_plan = p_plan
    and plan_started_on = p_previous_start and plan_expires_on = p_previous_end
  for update;
  if not found then
    raise exception 'O pacote mudou. Atualize a página antes de editar.';
  end if;

  previous_description := 'Renovação de Pilates · ' || to_char(p_previous_start,'DD/MM/YYYY') || ' a ' || to_char(p_previous_end,'DD/MM/YYYY');
  new_description := 'Renovação de Pilates · ' || to_char(p_start,'DD/MM/YYYY') || ' a ' || to_char(p_end,'DD/MM/YYYY');
  if (select count(*) from public.ledger
    where student_id = p_student_id and kind = 'income' and category = 'pagamento'
      and description = previous_description) <> 1 then
    raise exception 'Não foi possível identificar um único lançamento para essa vigência.';
  end if;

  update public.ledger l
  set description = new_description, amount = p_amount, method = p_method,
      paid_on = p_paid_on, installments = p_installments, competence_month = p_competence_month
  where l.student_id = p_student_id and l.kind = 'income' and l.category = 'pagamento'
    and l.description = previous_description
    and jsonb_build_object('id', l.id, 'amount', l.amount, 'method', l.method,
      'paid_on', l.paid_on, 'installments', l.installments, 'competence_month', l.competence_month) = p_payment
    and not exists (select 1 from public.ledger other
      where other.student_id = p_student_id and other.kind = 'income'
        and other.category = 'pagamento' and other.description = new_description and other.id <> l.id)
  returning l.id into payment_id;
  if not found then
    raise exception 'O lançamento mudou ou já existe pagamento para essas datas. Atualize e confira.';
  end if;

  update public.students set plan_started_on = p_start, plan_expires_on = p_end
  where id = p_student_id;
  if not found then
    raise exception 'Não foi possível atualizar a vigência do pacote.';
  end if;
end;
$$;

revoke all on function public.edit_pilates_renewal(uuid,text,date,date,date,date,jsonb,numeric,text,date,integer,date)
from public, anon;
grant execute on function public.edit_pilates_renewal(uuid,text,date,date,date,date,jsonb,numeric,text,date,integer,date)
to authenticated;
