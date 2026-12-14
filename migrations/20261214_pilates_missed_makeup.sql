alter table public.pilates_class_adjustments
  drop constraint pilates_class_adjustments_status_check,
  add constraint pilates_class_adjustments_status_check
    check (status in ('absent','excused','made_up','makeup_missed'));

CREATE OR REPLACE FUNCTION public.vitale_monthly_sessions_remaining(p_student uuid, p_plan text, p_start date, p_end date, p_day date)
 RETURNS integer
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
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
 ), forfeitures as (
  select count(*)::int as lost from public.pilates_class_adjustments a cross join terms
  where a.student_id=p_student and a.status='makeup_missed' and a.class_date between p_start and closing+7
 )
 select case when not coalesce(p_day between p_start and closing+7,false) then 0
             when p_day>closing then greatest(0,least(frequency*4-regular-makeup-lost,frequency-makeup-lost))
             else greatest(0,frequency*4-regular-least(makeup,greatest(0,frequency-lost))-lost)
        end
 from terms cross join counts cross join forfeitures;
$function$;

CREATE OR REPLACE FUNCTION public.vitale_set_class_adjustment(p_student_id uuid, p_class_date date, p_status text, p_makeup_date date DEFAULT NULL::date, p_note text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_student public.students%rowtype; v_role text; v_limit integer; v_used integer; v_expiry date; v_missing integer; v_today date := (now() at time zone 'America/Fortaleza')::date;
begin
 select role into v_role from public.staff where user_id=auth.uid() and active;
 select * into v_student from public.students where id=p_student_id and active for update;
 if not found then raise exception 'Aluno não encontrado';end if;
 if not coalesce(v_role in ('admin','reception') or (v_role='professional' and v_student.responsible_professional_id=auth.uid()),false) then raise exception 'Sem permissão' using errcode='42501';end if;
 if p_status is null or p_status not in ('absent','excused','made_up','makeup_missed') then raise exception 'Situação inválida';end if;
 v_expiry:=coalesce(v_student.plan_expires_on,v_student.plan_started_on+29);
 if not coalesce(p_class_date between v_student.plan_started_on and v_expiry+(case when p_status='makeup_missed' then 7 else 0 end),false) then raise exception 'Data fora do pacote';end if;
 v_limit:=case v_student.pilates_plan when 'monthly_1' then 1 when 'monthly_2' then 2 when 'monthly_3' then 3 else 0 end;
 if p_status='makeup_missed' then
  if p_class_date>v_today then raise exception 'Só confirme a falta na reposição após a data da aula';end if;
  if not exists(select 1 from public.pilates_class_adjustments a
    where a.student_id=p_student_id and a.class_date=p_class_date and a.status='makeup_missed') then
   select count(*) into v_used from public.pilates_class_adjustments a
   where a.student_id=p_student_id and a.class_date between v_student.plan_started_on and v_expiry+7
     and a.status in ('made_up','makeup_missed') and a.class_date<>p_class_date;
   if v_used>=v_limit or public.vitale_monthly_sessions_remaining(p_student_id,v_student.pilates_plan,v_student.plan_started_on,v_expiry,p_class_date)=0 then
    raise exception 'Este pacote não tem saldo para outra reposição';
   end if;
  end if;
 end if;
 if p_status='made_up' then
  if p_makeup_date is null or p_makeup_date<=p_class_date or p_makeup_date>v_expiry+7 or p_makeup_date>(now() at time zone 'America/Fortaleza')::date then raise exception 'Reposição fora do prazo';end if;
  if not exists(select 1 from public.attendance a where a.student_id=p_student_id and (a.occurred_at at time zone 'America/Fortaleza')::date=p_makeup_date) then raise exception 'Registre primeiro a presença da reposição';end if;
  if exists(select 1 from public.pilates_class_adjustments a where a.student_id=p_student_id and a.class_date<>p_class_date and a.status='made_up' and a.makeup_date=p_makeup_date) then raise exception 'Essa presença já foi usada em outra reposição';end if;
  select count(*) into v_used from public.pilates_class_adjustments a where a.student_id=p_student_id and a.class_date between v_student.plan_started_on and v_expiry+7 and a.status in ('made_up','makeup_missed') and a.class_date<>p_class_date;
  if v_used>=v_limit then raise exception 'Limite de reposições deste pacote atingido (%). A falta excedente é perdida.',v_limit;end if;
 end if;
 if exists(select 1 from public.attendance a where a.student_id=p_student_id and (a.occurred_at at time zone 'America/Fortaleza')::date=p_class_date) then raise exception 'Existe presença nessa data. Corrija a presença antes de registrar falta';end if;
 insert into public.pilates_class_adjustments(student_id,class_date,status,makeup_date,note,changed_by)
 values(p_student_id,p_class_date,p_status,case when p_status='made_up' then p_makeup_date end,left(p_note,500),auth.uid())
 on conflict(student_id,class_date) do update set status=excluded.status,makeup_date=excluded.makeup_date,note=excluded.note,changed_by=excluded.changed_by,changed_at=now();
 return jsonb_build_object('saved',true,'class_date',p_class_date,'status',p_status,'makeup_limit',v_limit);
end;
$function$;
