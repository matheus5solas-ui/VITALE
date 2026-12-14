-- Remaining eligible sessions on the requested day, including the seven-day makeup window.
create function public.vitale_monthly_sessions_remaining(
  p_student uuid, p_plan text, p_start date, p_end date, p_day date
) returns integer
language sql stable security invoker set search_path = ''
as $$
 with terms as (
  select case p_plan when 'monthly_1' then 1 when 'monthly_2' then 2 when 'monthly_3' then 3 else 0 end as frequency,
         coalesce(p_end,p_start+29) as closing
 ), counts as (
  select count(distinct local_date) filter (where local_date<=closing)::int as regular,
         count(distinct local_date) filter (where local_date>closing)::int as makeup
  from terms cross join lateral (
   select (a.occurred_at at time zone 'America/Fortaleza')::date as local_date
   from public.attendance a
   where a.student_id=p_student
     and not exists(select 1 from public.attendance_voids v where v.attendance_id=a.id)
  ) a
  where local_date between p_start and closing+7
 )
 select case when not coalesce(p_day between p_start and closing+7,false) then 0
             when p_day>closing then greatest(0,least(frequency*4-regular-makeup,frequency-makeup))
             else greatest(0,frequency*4-regular-least(makeup,frequency))
        end
 from terms cross join counts;
$$;

revoke all on function public.vitale_monthly_sessions_remaining(uuid,text,date,date,date) from public, anon;
grant execute on function public.vitale_monthly_sessions_remaining(uuid,text,date,date,date) to authenticated, service_role;

CREATE OR REPLACE FUNCTION public.facial_access_state(p_serial text)
 RETURNS jsonb
 LANGUAGE sql
 SET search_path TO ''
AS $function$
 select coalesce(jsonb_agg(jsonb_build_object(
   'user_id',b.user_id::text,
   'managed',balance.lesson_limit>0,
   'remaining',availability.remaining,
   'blocked',balance.lesson_limit>0 and availability.remaining=0,
   'allow_until',case when not validity.outside_window then balance.last_presence end
 )), '[]'::jsonb)
 from public.face_bindings b
 join public.devices d on d.id=b.device_id
 join public.students s on s.id=b.student_id
 cross join lateral public.vitale_facial_package_balance(
  s.id,s.pilates_plan,s.plan_started_on,s.plan_expires_on,s.test_plan_started_at
 ) balance
 cross join lateral (select coalesce(s.pilates_plan in ('monthly_1','monthly_2','monthly_3'),false)
  and not coalesce((now() at time zone 'America/Fortaleza')::date between s.plan_started_on
    and coalesce(s.plan_expires_on,s.plan_started_on+29)+7,false) as outside_window) validity
 cross join lateral (select case when s.pilates_plan in ('monthly_1','monthly_2','monthly_3')
   then public.vitale_monthly_sessions_remaining(s.id,s.pilates_plan,s.plan_started_on,s.plan_expires_on,(now() at time zone 'America/Fortaleza')::date)
   else greatest(0,balance.lesson_limit-balance.used) end as remaining) availability
 where d.serial=p_serial and d.active and s.active;
$function$;

CREATE OR REPLACE FUNCTION public.record_face_event(p_serial text, p_log_id bigint, p_user_id bigint, p_occurred_at timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare d uuid;s uuid;e uuid;a uuid;p uuid;plan text;plan_start timestamptz;last_presence timestamptz;monthly_start date;monthly_end date;balance record;
  event_day date := (p_occurred_at at time zone 'America/Fortaleza')::date;
begin
 select id into d from public.devices where serial=p_serial and active;
 if d is null then raise exception 'unknown device';end if;
 select student_id into s from public.face_bindings where device_id=d and user_id=p_user_id;
 if s is null then raise exception 'unknown facial user';end if;
 select pilates_plan,test_plan_started_at,plan_started_on,plan_expires_on into plan,plan_start,monthly_start,monthly_end from public.students where id=s and active for update;
 if not found then raise exception 'inactive student';end if;
 insert into public.face_events(device_id,log_id,user_id,occurred_at) values(d,p_log_id,p_user_id,p_occurred_at) on conflict(device_id,log_id) do nothing returning id into e;
 if e is null then return jsonb_build_object('duplicate',true);end if;
 if plan in ('monthly_1','monthly_2','monthly_3')
    and not coalesce(event_day between monthly_start and coalesce(monthly_end,monthly_start+29)+7,false) then
  return jsonb_build_object('blocked',true,'reason','outside_plan_validity','event_id',e);
 end if;
 select * into balance from public.vitale_facial_package_balance(s,plan,monthly_start,monthly_end,plan_start);
 if plan in ('monthly_1','monthly_2','monthly_3')
    and public.vitale_monthly_sessions_remaining(s,plan,monthly_start,monthly_end,event_day)=0 then
  return jsonb_build_object('blocked',true,'reason','plan_exhausted','event_id',e);
 end if;
 if plan='test_2' then
  if p_occurred_at<plan_start then return jsonb_build_object('blocked',true,'reason','previous_cycle','event_id',e);end if;
  if balance.used>=balance.lesson_limit then
   return jsonb_build_object('blocked',true,'reason','plan_exhausted','event_id',e);end if;
  last_presence:=balance.last_presence;
  if last_presence is not null and p_occurred_at<last_presence+interval '30 minutes' then
   return jsonb_build_object('duplicate',true,'reason','same_class','event_id',e);end if;
  select ap.id into a from public.appointments ap where ap.student_id=s and ap.activity='Pilates' and ap.status='scheduled'
   and (ap.starts_at at time zone 'America/Fortaleza')::date=(p_occurred_at at time zone 'America/Fortaleza')::date
   and not exists(select 1 from public.attendance t where t.appointment_id=ap.id)
   order by abs(extract(epoch from ap.starts_at-p_occurred_at)),ap.starts_at limit 1 for update;
 else
  select id into a from public.appointments where student_id=s and status in ('scheduled','present','completed')
  and p_occurred_at>=starts_at-interval '15 minutes' and p_occurred_at<ends_at
  order by (starts_at<=p_occurred_at) desc, case when starts_at<=p_occurred_at then starts_at end desc,starts_at asc limit 1 for update;
  if a is not null and exists(select 1 from public.attendance where appointment_id=a) then return jsonb_build_object('duplicate',true,'event_id',e);end if;
 end if;
 if plan is distinct from 'test_2' and a is null and exists(select 1 from public.attendance where student_id=s and (occurred_at at time zone 'America/Fortaleza')::date=(p_occurred_at at time zone 'America/Fortaleza')::date) then return jsonb_build_object('duplicate',true,'reason','same_day_without_second_appointment','event_id',e);end if;
 insert into public.attendance(student_id,appointment_id,face_event_id,occurred_at,source) values(s,a,e,p_occurred_at,'facial') returning id into p;
 if a is not null then update public.appointments set status='present' where id=a;end if;
 return jsonb_build_object('attendance_id',p,'requires_review',a is null);
end $function$;

CREATE OR REPLACE FUNCTION vitale_private.check_manual_attendance()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare s public.students; a public.appointments; lesson_limit int; lesson_day date; package_end date;
begin
 if new.source<>'manual' then return new;end if;
 select * into s from public.students where id=new.student_id for update;
 if not found or not s.active then raise exception 'Aluno indisponível';end if;
 select * into a from public.appointments where id=new.appointment_id and student_id=new.student_id for update;
 if not found or a.status<>'scheduled' or (s.pilates_plan is distinct from 'test_2' and a.starts_at>now()) then raise exception 'Confira o agendamento';end if;
 if new.recorded_by is distinct from auth.uid() then raise exception 'Autor inválido';end if;
 if exists(select 1 from public.attendance where appointment_id=a.id) then raise exception 'Presença já registrada' using errcode='23505';end if;
 if s.pilates_plan='test_2' and (new.occurred_at<s.test_plan_started_at or (select count(*) from public.attendance where student_id=s.id and occurred_at>=s.test_plan_started_at)>=2) then raise exception 'Pacote esgotado. Renove a matrícula antes de confirmar.';end if;
 if s.pilates_plan='test_2' and exists(select 1 from public.attendance where student_id=s.id and occurred_at>=s.test_plan_started_at and new.occurred_at<occurred_at+interval '30 minutes') then raise exception 'Esta aula já foi registrada. Aguarde 30 minutos para outra aula.';end if;
 lesson_limit:=case s.pilates_plan when 'monthly_1' then 4 when 'monthly_2' then 8 when 'monthly_3' then 12 else 0 end;
 if a.activity='Pilates' and lesson_limit>0 then
  lesson_day:=(new.occurred_at at time zone 'America/Fortaleza')::date;
  package_end:=coalesce(s.plan_expires_on,s.plan_started_on+29);
  if not coalesce(lesson_day between s.plan_started_on and package_end+7,false)
     or not coalesce((a.starts_at at time zone 'America/Fortaleza')::date between s.plan_started_on and package_end+7,false) then
   raise exception 'Pacote fora da vigência. Confira a data da aula antes de confirmar.';
  end if;
  if public.vitale_monthly_sessions_remaining(s.id,s.pilates_plan,s.plan_started_on,s.plan_expires_on,lesson_day)=0 then
   raise exception 'Pacote esgotado. Renove a matrícula antes de confirmar.';
  end if;
 end if;
 new.retain_until=greatest(new.retain_until,new.occurred_at+interval '17 months');
 return new;
end $function$;

CREATE OR REPLACE FUNCTION public.vitale_record_historical_presence(p_student_id uuid, p_date date, p_time time without time zone, p_note text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_student public.students%rowtype; v_role text; v_when timestamptz; v_id uuid; v_used int; v_limit int; v_appointment uuid; v_end timestamptz;
begin
 if auth.uid() is null then raise exception 'Faça login para registrar a presença' using errcode='42501';end if;
 select role into v_role from public.staff where user_id=auth.uid() and active;
 select * into v_student from public.students where id=p_student_id and active for update;
 if not found then raise exception 'Aluno não encontrado';end if;
 if not(v_role in ('admin','reception') or (v_role='professional' and v_student.responsible_professional_id=auth.uid())) then raise exception 'Sem permissão' using errcode='42501';end if;
 if p_date is null or p_time is null or p_date<v_student.plan_started_on or p_date>v_student.plan_expires_on+(case when v_student.pilates_plan in ('monthly_1','monthly_2','monthly_3') then 7 else 0 end) then raise exception 'Data e horário devem estar dentro do pacote';end if;
 v_when:=(p_date+p_time) at time zone 'America/Fortaleza';
 if v_when>now()+interval '2 minutes' then raise exception 'Presença futura não permitida';end if;
 if exists(select 1 from public.attendance where student_id=p_student_id and (occurred_at at time zone 'America/Fortaleza')::date=p_date) then raise exception 'Já existe presença nessa data';end if;
 v_limit:=case v_student.pilates_plan when 'monthly_1' then 4 when 'monthly_2' then 8 when 'monthly_3' then 12 else 0 end;
 select count(*) into v_used from public.attendance where student_id=p_student_id and (occurred_at at time zone 'America/Fortaleza')::date between v_student.plan_started_on and v_student.plan_expires_on;
 if v_limit>0 and v_used>=v_limit then raise exception 'Pacote esgotado';end if;
 select a.id into v_appointment from public.appointments a
 where a.student_id=p_student_id and a.activity='Pilates' and a.status='scheduled'
 and (a.starts_at at time zone 'America/Fortaleza')::date=p_date
 and not exists(select 1 from public.attendance t where t.appointment_id=a.id)
 order by abs(extract(epoch from (a.starts_at-v_when))) limit 1 for update;
 if v_appointment is null then
  if v_student.responsible_professional_id is null then raise exception 'Defina o professor responsável antes de registrar presença';end if;
  v_end:=v_when+interval '30 minutes';
  insert into public.appointments(student_id,professional_id,starts_at,ends_at,activity,status)
  values(p_student_id,v_student.responsible_professional_id,v_when,v_end,'Pilates','scheduled')
  returning id into v_appointment;
 end if;
 insert into public.attendance(student_id,appointment_id,occurred_at,source,recorded_by,taught_by_professional_id)
 values(p_student_id,v_appointment,v_when,'manual',auth.uid(),v_student.responsible_professional_id) returning id into v_id;
 return jsonb_build_object('saved',true,'attendance_id',v_id,'appointment_id',v_appointment);
end $function$
;
