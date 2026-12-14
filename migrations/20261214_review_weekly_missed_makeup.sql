create function public.vitale_confirm_weekly_missed_makeup(
  p_student_id uuid, p_week_start date, p_class_date date
) returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  staff_role text;
  student_owner uuid;
  weekly public.pilates_weekly_absences%rowtype;
begin
  select role into staff_role from public.staff where user_id=auth.uid() and active;
  select responsible_professional_id into student_owner
  from public.students where id=p_student_id and active for update;
  if not found or not coalesce(staff_role in ('admin','reception')
      or (staff_role='professional' and student_owner=auth.uid()),false) then
    raise insufficient_privilege using message='Sem permissão para revisar frequência.';
  end if;

  select * into weekly from public.pilates_weekly_absences
  where student_id=p_student_id and week_start=p_week_start for update;
  if not found or weekly.status<>'pending_review' or weekly.missing_classes<1 then
    raise exception 'Esta pendência já foi conferida. Atualize a lista.';
  end if;
  if not coalesce(p_class_date between weekly.week_start and weekly.week_end,false) then
    raise exception 'Informe uma data dentro da semana em conferência.';
  end if;

  perform public.vitale_set_class_adjustment(p_student_id,p_class_date,'makeup_missed',null,
    coalesce((select note from public.pilates_class_adjustments
      where student_id=p_student_id and class_date=p_class_date),'Confirmada na conferência semanal.'));
  perform public.vitale_review_weekly_absence(p_student_id,p_week_start,'reviewed',null);
end;
$$;

revoke all on function public.vitale_confirm_weekly_missed_makeup(uuid,date,date) from public, anon;
grant execute on function public.vitale_confirm_weekly_missed_makeup(uuid,date,date) to authenticated;
