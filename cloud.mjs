import {SUPABASE_URL,SUPABASE_KEY} from './config.mjs';
const $=id=>document.getElementById(id);
let session=null,staff=null,data={students:[],appointments:[],attendance:[],professionals:[],pilates_weekly_absences:[],pilates_class_adjustments:[],attendance_voids:[]};
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const day=d=>new Intl.DateTimeFormat('en-CA',{timeZone:'America/Fortaleza',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(d));
const today=day(new Date());$('date').value=today;
const notify=s=>$('message').textContent=s;
const sessionKey='vitale.session';
const viewKey='vitale.activeView';
let refreshing=null,polling=false;
function saveSession(result){session={access_token:result.access_token,refresh_token:result.refresh_token,user:result.user,expires_at:Date.now()/1000+result.expires_in};try{sessionStorage.setItem(sessionKey,JSON.stringify(session));}catch{}}
async function refreshSession(){
 if(refreshing)return refreshing;
 if(!session?.refresh_token){logout();throw Error('Entre novamente para continuar.');}
 const original=session;
 refreshing=(async()=>{const r=await fetch(SUPABASE_URL+'/auth/v1/token?grant_type=refresh_token',{method:'POST',headers:{apikey:SUPABASE_KEY,'Content-Type':'application/json'},body:JSON.stringify({refresh_token:original.refresh_token}),signal:AbortSignal.timeout(12000)});
 if(!r.ok){if([400,401,403].includes(r.status))logout();throw Error('Não foi possível renovar a sessão. Tente novamente.');}
 const result=await r.json();if(session!==original)throw Error('Sessão encerrada.');saveSession(result);
 })();try{await refreshing;}finally{refreshing=null;}
}
async function enterWorkspace(){
 const rows=await api('/rest/v1/staff?select=user_id,name,role,active');staff=rows.find(x=>x.user_id===session?.user.id);
 if(!staff?.active){logout();throw Error('Seu acesso à clínica ainda não foi habilitado.');}
 $('loginPanel').classList.add('hidden');$('workspace').classList.remove('hidden');$('identity').textContent=staff.name+' · '+({admin:'Administrador',reception:'Recepção',professional:'Profissional'}[staff.role]);
 $('newStudent').classList.toggle('hidden',staff.role==='professional');$('newPatient').classList.toggle('hidden',staff.role==='professional');$('newAppointment').classList.toggle('hidden',staff.role==='professional');applyRoles();await reload();
}

async function api(path,options={},retry=true){
 if(!session){throw Error('Entre novamente para continuar.');}
 if(session.expires_at<=Date.now()/1000+60)await refreshSession();
 const response=await fetch(SUPABASE_URL+path,{...options,headers:{apikey:SUPABASE_KEY,Authorization:`Bearer ${session.access_token}`,'Content-Type':'application/json',Prefer:'return=representation',...options.headers},signal:AbortSignal.timeout(12000)});
 if(response.status===401){if(retry){await refreshSession();return api(path,options,false);}logout();throw Error('Sua sessão expirou. Entre novamente.');}
 if(!response.ok&&path.startsWith('/functions/')){const error=await response.json().catch(()=>({}));throw Error(error.message||'Não foi possível concluir esta operação.');}
 if(!response.ok&&path.startsWith('/rest/v1/attendance')){const error=await response.json().catch(()=>({}));throw Error(error.code==='23505'?'Esta aula já tem presença registrada.':error.message?.includes('Pacote')?error.message:'Não foi possível confirmar a presença. Confira o agendamento e o saldo.');}
 if(!response.ok&&path==='/rest/v1/rpc/vitale_record_historical_presence'){
  const error=await response.json().catch(()=>({}));
  const known=['Faça login para registrar a presença','Aluno não encontrado','Sem permissão','Data e horário devem estar dentro do pacote','Presença futura não permitida','Já existe presença nessa data','Pacote esgotado','Defina o professor responsável antes de registrar presença','Confira o agendamento','Autor inválido','Presença já registrada','Aluno indisponível'];
  const message=known.find(m=>error.message?.includes(m));
  throw Error(message||('Falha ao registrar presença histórica (HTTP '+response.status+(error.code?', código '+error.code:'')+'). Informe este código ao administrador.'));
 }
 if(!response.ok&&path==='/rest/v1/rpc/vitale_link_facial_student'){
  const error=await response.json().catch(()=>({}));
  const message=error.message||'';
  if(message.includes('ID já pertence a outro aluno'))throw Error('Este ID já está vinculado a outro cadastro, que pode estar arquivado. Confira o vínculo antes de reutilizá-lo.');
  if(message.includes('Aluno já possui ID facial'))throw Error('Este aluno já possui um ID facial. Use Editar ID facial.');
 }
 if(!response.ok)throw Error(response.status===403?'Seu perfil não permite esta ação.':response.status===409?'Já existe um registro com esses dados.':'Não foi possível salvar ou carregar. Tente novamente.');
 return response.status===204?null:response.json();
}
function logout(){try{sessionStorage.removeItem(sessionKey);sessionStorage.removeItem(viewKey);}catch{}session=null;staff=null;data={students:[],appointments:[],attendance:[],professionals:[]};facialRoster=null;facialRosterError=null;$('loginPanel').classList.remove('hidden');$('workspace').classList.add('hidden');$('password').value='';$('studentForm').reset();$('appointmentForm').reset();document.querySelectorAll('dialog[open]').forEach(d=>d.close());render();}
$('loginForm').onsubmit=async e=>{e.preventDefault();$('loginMessage').textContent='Entrando…';const password=$('password').value;try{
 const r=await fetch(SUPABASE_URL+'/auth/v1/token?grant_type=password',{method:'POST',headers:{apikey:SUPABASE_KEY,'Content-Type':'application/json'},body:JSON.stringify({email:$('email').value.trim().includes('@')?$('email').value.trim():$('email').value.trim().toLowerCase()+'@login.vitale.invalid',password}),signal:AbortSignal.timeout(12000)});
 if(!r.ok)throw Error('Não foi possível entrar. Confira seu usuário e senha.');
 const result=await r.json();saveSession(result);$('password').value='';await enterWorkspace();$('loginMessage').textContent='';
 }catch(err){$('loginMessage').textContent=err.message;}finally{$('password').value='';}};
$('logout').onclick=async()=>{try{if(session)await api('/auth/v1/logout',{method:'POST'});}catch{}finally{logout();}};
async function allRows(table,order="",select="*"){let result=[];for(let offset=0;;offset+=1000){const page=await api(`/rest/v1/${table}?select=${select}&limit=1000&offset=${offset}${order?"&order="+order:""}`);result.push(...page);if(page.length<1000)return result;}}
async function reload(){const userId=session?.user.id;if(staff?.role==='professional'){const classRows=$('classRows');if(classRows)classRows.innerHTML='<p class="empty">Atualizando alunos autorizados…</p>';}const result=await Promise.all(['students','appointments','attendance','professionals','pilates_weekly_absences','pilates_class_adjustments','attendance_voids'].map(t=>allRows(t,t==='students'?'name.asc,id.asc':'')));if(!session||session.user.id!==userId)return;['students','appointments','attendance','professionals','pilates_weekly_absences','pilates_class_adjustments','attendance_voids'].forEach((t,i)=>data[t]=result[i]);render();refreshFacialStudentOptions();window.dispatchEvent(new Event('vitale:refresh'));if(['admin','reception'].includes(staff?.role))loadFacialRoster();}
const name=id=>data.students.find(s=>s.id===id)?.name||'Aluno';
let facialRoster=null,facialRosterError=null,facialLoading=false;
async function loadFacialRoster(){
 if(!session||!staff||!['admin','reception'].includes(staff.role))return;
 facialLoading=true;renderFacialRoster();
 try{
  const rows=await api('/rest/v1/rpc/vitale_facial_roster',{method:'POST',body:'{}'});
  facialRoster=Array.isArray(rows)?rows:[];facialRosterError=null;
 }catch(error){facialRoster=null;facialRosterError=error.message||'Falha ao consultar os vínculos.';}
 finally{facialLoading=false;renderFacialRoster();refreshFacialStudentOptions();}
}
function renderFacialRoster(){
 const pro=$('faceProfessionalRows'),stu=$('faceStudentRows');if(!pro||!stu)return;
 const linked=facialRoster||[];
 const byStudent=new Map(linked.filter(r=>r.student_id).map(r=>[r.student_id,r]));
 const professionals=data.professionals.filter(p=>p.active);
 const activeStudents=data.students.filter(s=>s.active&&s.activity==='Pilates').sort((a,b)=>a.name.localeCompare(b.name,'pt-BR'));
 $('faceProfessionalCount').textContent=professionals.length;
 $('faceStudentCount').textContent=activeStudents.length;
 const person=(person,extra,status)=>`<div class="facial-person"><strong>${esc(person.name)}</strong><small>${esc(extra)}</small><span class="facial-pill">${esc(status)}</span></div>`;
 pro.innerHTML=professionals.map(p=>person(p,'ID facial: não vinculado','Cadastro facial não confirmado')).join('')||'<p class="empty">Nenhum profissional ativo.</p>';
 stu.innerHTML=activeStudents.map(s=>{
  const b=byStudent.get(s.id);
  const detail=b?`ID Control iD: ${b.user_id} · Aparelho: ${b.device_name||'Cadastrado'}`:'Nenhum ID facial vinculado';
  const status=b?(b.active?'Vínculo ativo · biometria não verificada':'Vínculo inativo'):'Facial pendente';
  const action=b?(staff?.role==='admin'?`<button type="button" class="secondary" data-edit-facial="${s.id}">Editar ID facial</button>`:''):(['admin','reception'].includes(staff?.role)?`<button type="button" class="secondary" data-link-facial-student="${s.id}">Vincular ID facial</button>`:'');
  return `<div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap">${person(s,detail,status)}${action}</div>`;
 }).join('')||(facialLoading?'<p class="empty">Consultando alunos…</p>':'<p class="empty">Nenhum aluno ativo disponível.</p>');
 $('faceStatus').textContent=facialLoading?'Atualizando vínculos…':facialRosterError?'Não foi possível consultar os vínculos faciais: '+facialRosterError:'Alunos sem ID facial aparecem como pendentes. A lista não verifica a biometria armazenada no Control iD em tempo real.';
}
document.addEventListener('click',e=>{
 const btn=e.target.closest('[data-link-facial-student]');if(!btn)return;
 if(!['admin','reception'].includes(staff?.role))return;
 const sel=$('faceLinkStudent');if(!sel)return;
 sel.value=btn.dataset.linkFacialStudent;
 if(sel.value!==btn.dataset.linkFacialStudent){$('faceLinkMessage').textContent='Atualize os vínculos antes de cadastrar este aluno.';return;}
 $('faceLinkId').focus();
 $('faceLinkId').scrollIntoView({behavior:'smooth',block:'center'});
});

$('refreshFace').onclick=()=>loadFacialRoster();
function refreshFacialStudentOptions(){
 const sel=$('faceLinkStudent');if(!sel)return;
 const previous=sel.value;
 const linked=new Set((facialRoster||[]).filter(r=>r.student_id).map(r=>r.student_id));
 sel.innerHTML='<option value="">Selecione um aluno</option>'+data.students.filter(s=>s.active&&!linked.has(s.id)).sort((a,b)=>a.name.localeCompare(b.name,'pt-BR')).map(s=>'<option value="'+esc(s.id)+'">'+esc(s.name)+'</option>').join('');
 if([...sel.options].some(o=>o.value===previous))sel.value=previous;
}
$('faceLinkForm').addEventListener('submit',async e=>{
 e.preventDefault();
 if(!['admin','reception'].includes(staff?.role)){$('faceLinkMessage').textContent='Seu perfil não possui permissão para vincular alunos.';return;}
 const studentId=$('faceLinkStudent').value,raw=$('faceLinkId').value.trim();
 const status=$('faceLinkMessage'),btn=$('faceLinkButton');
 if(!studentId||!/^[0-9]+$/.test(raw)||BigInt(raw)<1n){status.textContent='Selecione o aluno e informe um ID facial válido.';return;}
 const student=data.students.find(s=>s.id===studentId);
 if(!student){status.textContent='Aluno não encontrado. Atualize a lista e tente novamente.';return;}
 if(!confirm('Vincular o ID '+raw+' do Control iD ao aluno '+student.name+'? Confira o número no aparelho.'))return;
 btn.disabled=true;status.textContent='Salvando vínculo…';
 try{
  await api('/rest/v1/rpc/vitale_link_facial_student',{method:'POST',body:JSON.stringify({p_student_id:studentId,p_user_id:Number(raw)})});
  status.textContent='Vínculo salvo. Os reconhecimentos serão sincronizados pelo conector.';
  $('faceLinkId').value='';
  await loadFacialRoster();
 }catch(err){status.textContent='Não foi possível vincular: '+err.message;}
 finally{btn.disabled=false;}
});


const agendaWeekdays = ['Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado', 'Domingo'];
const pilatesShifts = {morning:'Manhã', afternoon:'Tarde', evening:'Noite'};

function renderPilatesAgenda(students){
 const picker = $('pilatesShiftStudent');
 const selected = picker.value;
 picker.innerHTML = '<option value="">Selecione um aluno</option>'+students.map(student=>
  '<option value="'+esc(student.id)+'">'+esc(student.name)+'</option>'
 ).join('');
 picker.value = selected;
 const timeAt = (student,index)=>(student.pilates_weekly_times?.[index]||'').slice(0,5);
 const cell = (students,index)=>{
  if(!students.length)return '<td>0</td>';
  return '<td><details><summary>'+students.length+'</summary><ul>'+[...students]
   .sort((a,b)=>(timeAt(a,index)||'99:00').localeCompare(timeAt(b,index)||'99:00')||a.name.localeCompare(b.name,'pt-BR'))
   .map(student=>'<li>'+esc(timeAt(student,index)||'Sem horário')+' · '+esc(student.name)+'</li>').join('')+
   '</ul></details></td>';
 };
 $('pilatesShiftRows').innerHTML = agendaWeekdays.map((weekday,index)=>
  '<tr><th scope="row">'+weekday+'</th>'+Object.keys(pilatesShifts).map(shift=>
   cell(students.filter(student=>student.pilates_weekly_shifts?.[index]===shift),index)
  ).join('')+cell(students.filter(student=>student.weekly_class_days?.includes(index+1)&&
   !student.pilates_weekly_shifts?.[index]),index)+'</tr>'
 ).join('');
 const missing = students.filter(student=>!student.pilates_weekly_shifts?.some(Boolean)||
  agendaWeekdays.some((_,index)=>(student.weekly_class_days?.includes(index+1)||
   student.pilates_weekly_shifts?.[index])&&(!student.pilates_weekly_shifts?.[index]||!timeAt(student,index)))).length;
 $('pilatesShiftCoverage').textContent = missing+' de '+students.length+' alunos com horário ou turno pendente.';
}

const shiftHours = {morning:['07:00','11:00'], afternoon:['15:00','17:00'], evening:['18:00','19:00']};

function fillPilatesSchedule(container,student){
 container.innerHTML=agendaWeekdays.map((weekday,index)=>
  '<div><strong>'+weekday+(student?.weekly_class_days?.includes(index+1)?' · dia habitual':'')+'</strong>'+
  '<label>Horário<input type="time" name="pilatesTime" value="'+
  esc((student?.pilates_weekly_times?.[index]||'').slice(0,5))+'"></label>'+
  '<label>Turno<select name="pilatesShift"><option value="">A definir</option>'+
  Object.entries(pilatesShifts).map(([value,label])=>'<option value="'+value+'"'+
   (student?.pilates_weekly_shifts?.[index]===value?' selected':'')+'>'+label+'</option>').join('')+
  '</select></label></div>'
 ).join('');
}

function readPilatesSchedule(form){
 const times=form.getAll('pilatesTime').map(time=>time||null);
 const shifts=form.getAll('pilatesShift');
 for(const [index,time] of times.entries()){
  if(!time)continue;
  const match=Object.keys(shiftHours).find(shift=>time>=shiftHours[shift][0]&&time<=shiftHours[shift][1]);
  if(!match||shifts[index]&&shifts[index]!==match)
   throw Error(agendaWeekdays[index]+': confira se o horário está dentro do turno indicado.');
  shifts[index]=match;
 }
 return {pilates_weekly_times:times,pilates_weekly_shifts:shifts};
}

function showAgenda(kind){
 const pilates = kind==='pilates';
 $('pilatesAgenda').classList.toggle('hidden',!pilates);
 $('physioAgenda').classList.toggle('hidden',pilates);
 $('showPilatesAgenda').setAttribute('aria-pressed',pilates);
 $('showPhysioAgenda').setAttribute('aria-pressed',!pilates);
}
$('showPilatesAgenda').onclick=()=>showAgenda('pilates');
$('showPhysioAgenda').onclick=()=>showAgenda('physio');
$('editPilatesShifts').onclick=()=>{
 const student = data.students.find(s=>s.id===$('pilatesShiftStudent').value);
 if(!student)return notify('Selecione um aluno de Pilates.');
 $('pilatesShiftTitle').textContent = 'Turnos habituais · '+student.name;
 const form = $('pilatesShiftForm');
 form.dataset.studentId=student.id;
 fillPilatesSchedule($('pilatesShiftDays'),student);
 $('pilatesShiftMessage').textContent='';
 $('pilatesShiftDialog').showModal();
};
$('pilatesShiftForm').onsubmit=async event=>{
 event.preventDefault();
 const form=event.target, button=form.querySelector('[type="submit"]');
 const id=form.dataset.studentId;
 button.disabled=true;
 try{
  const rows=await api('/rest/v1/students?id=eq.'+encodeURIComponent(id)+'&activity=eq.Pilates&active=eq.true',
   {method:'PATCH',body:JSON.stringify(readPilatesSchedule(new FormData(form)))});
  if(rows?.length!==1)throw Error('Não foi possível salvar os turnos deste aluno.');
  const student=data.students.find(s=>s.id===id);
  if(student)Object.assign(student,rows[0]);
  render();
  $('pilatesShiftDialog').close();
  notify('Turnos de Pilates atualizados.');
 }catch(error){$('pilatesShiftMessage').textContent=error.message;}
 finally{button.disabled=false;}
};

function studentPaymentButton(student){
 return staff?.role==='admin'&&student.active
  ? '<button type="button" class="secondary" data-student-payment="'+esc(student.id)+'">Lançar pagamento</button>'
  : '';
}

function render(){
 const selectedStudent=$('appointmentStudent').value,selectedProfessional=$('professional').value;
 const testStudentIds=new Set(data.students.filter(isTestStudent).map(s=>s.id));
 const activeStudents=data.students.filter(s=>s.active&&!isTestStudent(s));
 $('countStudents').textContent=activeStudents.filter(s=>s.activity==='Pilates'&&
  (staff?.role!=='professional'||s.responsible_professional_id===session?.user?.id)).length;
 $('countPhysioPatients').textContent=activeStudents.filter(s=>s.activity==='Fisioterapia').length;
 $('countAppointments').textContent=data.appointments.filter(a=>a.activity==='Fisioterapia'&&a.status!=='cancelled'&&!testStudentIds.has(a.student_id)&&day(a.starts_at)===today).length;
 $('countAttendance').textContent=data.attendance.filter(a=>!testStudentIds.has(a.student_id)&&day(a.occurred_at)===today).length;
 renderPilatesAgenda(activeStudents.filter(s=>s.activity==='Pilates'&&
  (staff?.role!=='professional'||s.responsible_professional_id===session?.user?.id)));
 const absenceSummary=$('weeklyAbsenceSummary');
 if(absenceSummary){
  const rows=(data.pilates_weekly_absences||[]).filter(w=>w.status==='pending_review'&&w.missing_classes>0&&data.students.some(s=>s.id===w.student_id&&s.active&&(staff?.role!=='professional'||s.responsible_professional_id===session?.user?.id)));
  absenceSummary.innerHTML=rows.length?'<h3>Faltas e justificativas</h3>'+rows.sort((a,b)=>b.week_start.localeCompare(a.week_start)).map(w=>'<p><strong>'+esc(name(w.student_id))+'</strong> · semana '+esc(w.week_start)+' a '+esc(w.week_end)+' · '+w.missing_classes+' aula(s): <strong>Aguardando conferência</strong></p>').join(''):'<p>Nenhuma falta aguardando conferência.</p>';
 }
 const absenceBox=$('weeklyAbsenceAlerts');
 if(absenceBox){
  const pending=(data.pilates_weekly_absences||[]).filter(w=>w.status==='pending_review'&&w.missing_classes>0&&data.students.some(s=>s.id===w.student_id&&(staff?.role!=='professional'||s.responsible_professional_id===session?.user?.id))).sort((a,b)=>b.week_start.localeCompare(a.week_start));
  absenceBox.innerHTML='<h3>Frequência semanal · '+pending.length+' pendência(s) para conferir</h3>'+(pending.length?pending.map(w=>'<div class="card" style="margin:8px 0;padding:14px"><strong>'+esc(name(w.student_id))+'</strong> · semana '+esc(w.week_start)+' a '+esc(w.week_end)+'<p>'+w.attended_classes+' de '+w.expected_classes+' aula(s) · '+w.missing_classes+' possível(is) falta(s). Confira os dias combinados e reposições antes de confirmar.</p><button type="button" data-review-week-history data-absence-action="reviewed" data-absence-student="'+w.student_id+'" data-absence-week="'+w.week_start+'">Confirmar falta</button> <button type="button" class="secondary" data-absence-action="excused" data-absence-student="'+w.student_id+'" data-absence-week="'+w.week_start+'">Desconsiderar / justificar</button></div>').join(''):'<p>Nenhuma frequência pendente de conferência.</p>');
 }
 $('appointments').innerHTML=data.appointments.filter(a=>a.activity==='Fisioterapia'&&day(a.starts_at)===$('date').value).sort((a,b)=>a.starts_at.localeCompare(b.starts_at)).map(a=>`<tr><td>${new Date(a.starts_at).toLocaleTimeString('pt-BR',{timeZone:'America/Fortaleza',hour:'2-digit',minute:'2-digit'})}</td><td><button class="secondary" data-view-student="${a.student_id}">${esc(name(a.student_id))}</button></td><td>${esc(a.activity)}</td><td>${esc(data.professionals.find(p=>p.user_id===a.professional_id)?.name||'Profissional')}</td><td>${esc({scheduled:'Agendado',present:'Presente',cancelled:'Cancelado',completed:'Concluído',absent:'Falta'}[a.status])}</td><td>${a.status==='scheduled'?`<button data-present="${a.id}">Confirmar presença</button>`:'—'}</td></tr>`).join('')||'<tr><td colspan="6" class="empty">Nenhum agendamento nesta data.</td></tr>';
 const studentTableHtml=data.students.filter(s=>s.activity!=='Fisioterapia'&&s.active&&(staff?.role!=='professional'||s.responsible_professional_id===session?.user?.id)&&s.name.toLocaleLowerCase('pt-BR').includes($('search').value.trim().toLocaleLowerCase('pt-BR'))&&s.student_code.toUpperCase().includes(($('studentCodeSearch').value||'').trim().toUpperCase())).sort((a,b)=>a.name.localeCompare(b.name,'pt-BR',{sensitivity:'base'})||a.id.localeCompare(b.id)).map(s=>`<tr><td><strong>${esc(s.student_code)}</strong></td><td>${esc(s.name)}</td><td>${esc(s.phone)}</td><td>${studentAge(s.birth_date)}</td><td>${esc(s.activity)}</td><td><button class="secondary" data-view-student="${s.id}">Ver informações</button> ${staff?.role==='admin'||(staff?.role==='professional'&&s.responsible_professional_id===staff.user_id)?`<button type="button" class="secondary" data-training-student="${s.id}">Ficha técnica</button>`:''} ${staff?.role!=='professional'?`<button data-edit-student="${s.id}">Editar</button>`:''} <button type="button" class="secondary" data-edit-weekdays="${s.id}">Dias da semana</button> ${studentPaymentButton(s)} ${staff?.role==='admin'?`<button type="button" class="secondary" data-archive-student="${s.id}" style="color:#a52828;border-color:#d6a6a6">Excluir</button>`:''}</td></tr>`).join('')||'<tr><td colspan="6" class="empty">Nenhum aluno disponível para seu perfil.</td></tr>';
 const patientTableHtml=data.students.filter(s=>s.activity==='Fisioterapia'&&s.active&&(staff?.role!=='professional'||s.responsible_professional_id===session?.user?.id)&&s.name.toLocaleLowerCase('pt-BR').includes($('search').value.trim().toLocaleLowerCase('pt-BR'))&&s.student_code.toUpperCase().includes(($('studentCodeSearch').value||'').trim().toUpperCase())).sort((a,b)=>a.name.localeCompare(b.name,'pt-BR')).map(s=>`<tr><td><strong>${esc(s.student_code)}</strong></td><td>${esc(s.name)}</td><td>${esc(s.phone)}</td><td>${studentAge(s.birth_date)}</td><td>${esc(data.professionals.find(p=>p.user_id===s.responsible_professional_id)?.name||'A definir')}</td><td>${esc(s.payment_method||'A definir')}${s.payment_installments>1?' · '+s.payment_installments+'x':''}</td><td><button class="secondary" data-view-student="${s.id}">Ver informações</button> ${staff?.role!=='professional'?'<button data-edit-student="'+s.id+'">Editar</button>':''} ${studentPaymentButton(s)}</td></tr>`).join('')||'<tr><td colspan="7" class="empty">Nenhum paciente de fisioterapia cadastrado.</td></tr>';
 $('patientRows').innerHTML=patientTableHtml;
 $('pilatesRoster').classList.toggle('hidden',$('patientsOnly').getAttribute('aria-pressed')==='true');
 if($('studentRows').innerHTML!==studentTableHtml)$('studentRows').innerHTML=studentTableHtml;
 $('attendanceRows').innerHTML=[...data.attendance].sort((a,b)=>b.occurred_at.localeCompare(a.occurred_at)).map(a=>`<tr><td>${esc(name(a.student_id))}</td><td>${new Date(a.occurred_at).toLocaleString('pt-BR',{timeZone:'America/Fortaleza'})}</td><td>${a.source==='facial'?'Facial':'Manual'}</td><td>${a.appointment_id?'Aula vinculada':'Conferir'}</td></tr>`).join('')||'<tr><td colspan="4" class="empty">Nenhuma presença.</td></tr>';
 $('appointmentStudent').innerHTML='<option value="">Selecione</option>'+data.students.filter(s=>s.active&&s.activity==='Fisioterapia'&&!isTestStudent(s)).map(s=>`<option value="${s.id}">${esc(s.name)}</option>`).join('');
 $('professional').innerHTML='<option value="">Selecione</option>'+data.professionals.filter(p=>p.active).map(p=>`<option value="${p.user_id}">${esc(p.name)}</option>`).join('');
 $('appointmentStudent').value=selectedStudent;$('professional').value=selectedProfessional;renderClasses();renderFacialRoster();
}
document.querySelectorAll('[data-view]').forEach(b=>b.onclick=()=>{if(b.dataset.roles&&!b.dataset.roles.split(',').includes(staff?.role))return;try{sessionStorage.setItem(viewKey,b.dataset.view);}catch{}if(b.dataset.view==='classes')renderClasses();document.querySelectorAll('[data-view]').forEach(x=>x.classList.toggle('active',x===b));['agenda','classes','students','attendance','face','finance','team','clinical','partners','whatsapp'].forEach(id=>$(id).classList.toggle('hidden',id!==b.dataset.view&&!(id==='attendance'&&b.dataset.view==='classes')));if(b.dataset.view==='classes')showRenewals(!$('classRenewals').classList.contains('hidden'));$('title').textContent=b.textContent;});
document.querySelectorAll('[data-close]').forEach(b=>b.onclick=()=>$(b.dataset.close).close());
$('newStudent').onclick=()=>{openStudent(null,'Pilates');};$('newPatient').onclick=()=>{openStudent(null,'Fisioterapia');};
$('newAppointment').onclick=()=>{if(!data.students.some(s=>s.active&&s.activity==='Fisioterapia'&&!isTestStudent(s)))return notify('Cadastre um paciente de fisioterapia primeiro.');if(!data.professionals.some(p=>p.active))return notify('Cadastre os profissionais autorizados antes de agendar.');document.querySelector('[data-view=agenda]').click();showAgenda('physio');$('appointmentForm').elements.day.value=$('date').value||today;$('appointmentDialog').showModal();};
$('studentForm').onsubmit=async e=>{e.preventDefault();const button=e.target.querySelector('button');button.disabled=true;try{const d=Object.fromEntries(new FormData(e.target));const isCreate=e.target.dataset.mode==='create';if(isCreate&&d.id)throw Error('Cadastro novo contém identificador anterior. Feche e abra novamente. Nenhum dado foi alterado.');if(!isCreate&&!d.id)throw Error('Identificador do aluno não encontrado. Nenhum dado foi alterado.');if(!d.name.trim())throw Error('Informe o nome.');if(d.activity==='Pilates'&&d.pilates_plan?.startsWith('monthly_')&&!d.plan_started_on)throw Error('Informe o início do pacote mensal.');if(d.physio_first_visit_on>day(new Date()))throw Error('Informe uma data de atendimento que já aconteceu.');if(d.activity==='Pilates'&&d.plan_expires_on&&d.plan_started_on&&d.plan_expires_on<d.plan_started_on)throw Error('O vencimento não pode ser anterior ao início.');if(d.activity==='Fisioterapia'&&(!d.responsible_professional_id||Number(d.payment_installments)<1||Number(d.payment_installments)>24))throw Error('Selecione o profissional e confira as parcelas previstas.');if(d.birth_date&&(d.birth_date>day(new Date())||d.birth_date<'1900-01-01'))throw Error('Confira a data de nascimento.');const body={name:d.name.trim(),phone:d.phone.trim()||null,activity:d.activity,birth_date:d.birth_date||null,address:d.address.trim()||null,health_conditions:d.health_conditions.trim()||null,pilates_plan:d.activity==='Pilates'?(d.pilates_plan||null):null,pilates_reason:d.activity==='Pilates'?(d.pilates_reason.trim()||null):null,responsible_professional_id:d.responsible_professional_id||null,plan_started_on:d.activity==='Pilates'&&d.pilates_plan!=='daily'?(d.plan_started_on||null):null,plan_expires_on:d.activity==='Pilates'&&d.pilates_plan!=='daily'?(d.plan_expires_on||null):null,payment_method:d.activity==='Fisioterapia'?(d.payment_method||null):null,payment_installments:d.activity==='Fisioterapia'?(Number(d.payment_installments)||1):null,payment_notes:d.activity==='Fisioterapia'?(d.payment_notes?.trim()||null):null,physio_first_visit_on:d.activity==='Fisioterapia'?(d.physio_first_visit_on||null):null};const existing=d.id?data.students.find(x=>x.id===d.id):null;
if(monthlyLessonLimit[body.pilates_plan]&&body.plan_expires_on&&
 ['activity','pilates_plan','plan_started_on','plan_expires_on'].some(key=>existing?.[key]!==body[key])){
 const minimumEnd=addCalendarDays(body.plan_started_on,29);
 if(body.plan_expires_on<minimumEnd)throw Error(monthlyPackageDateMessage(minimumEnd));
}

if(d.id&&!existing)throw Error('Aluno não encontrado. Atualize a página.');
const nameChanged=!!existing&&existing.name!==body.name;
let confirmation=null;
if(nameChanged){
 if(staff?.role!=='admin')throw Error('Somente o administrador pode alterar o nome de um aluno.');
 confirmation=prompt('ATENÇÃO: você está alterando a identidade de '+existing.name+' para '+body.name+'. Para autorizar, digite exatamente ALTERAR:');
 if(confirmation!=='ALTERAR')throw Error('Alteração de nome cancelada. Nenhum dado foi salvo.');
 body.name=existing.name;
}
if(d.activity==='Pilates')Object.assign(body,readPilatesSchedule(new FormData(e.target)));
await api('/rest/v1/students'+(d.id?'?id=eq.'+encodeURIComponent(d.id):''),{method:d.id?'PATCH':'POST',body:JSON.stringify(body)});
if(nameChanged)await api('/rest/v1/rpc/vitale_confirm_student_name_change',{method:'POST',body:JSON.stringify({p_student_id:d.id,p_expected_name:existing.name,p_new_name:d.name.trim(),p_confirmation:confirmation})});await reload();e.target.reset();e.target.elements.id.value='';e.target.dataset.mode='';$('studentDialog').close();notify(isCreate?'Aluno salvo no banco.':'Cadastro atualizado.');}catch(err){notify(err.message);}finally{button.disabled=false;}};
$('appointmentForm').onsubmit=async e=>{e.preventDefault();try{const d=Object.fromEntries(new FormData(e.target));const start=new Date(`${d.day}T${d.time}:00-03:00`);await api('/rest/v1/appointments',{method:'POST',body:JSON.stringify({student_id:d.studentId,professional_id:d.professional,starts_at:start.toISOString(),ends_at:new Date(+start+3600000).toISOString(),activity:'Fisioterapia'})});await reload();e.target.reset();$('appointmentDialog').close();notify('Agendamento salvo.');}catch(err){notify(err.message);}};
const weeklyReasonDialog=document.createElement('dialog');
weeklyReasonDialog.innerHTML='<form style="display:grid;gap:12px"><h3>Desconsiderar falta semanal</h3>'+
 '<label>Motivo<textarea name="reason" required maxlength="500" rows="3"></textarea></label>'+
 '<small>A justificativa vale para as faltas deste resumo semanal.</small>'+
 '<div class="toolbar"><button type="submit">Salvar justificativa</button> <button type="button" class="secondary">Cancelar</button></div></form>';
document.body.append(weeklyReasonDialog);
weeklyReasonDialog.querySelector('button[type="button"]').onclick=()=>weeklyReasonDialog.close();
const weeklyHistoryDialog=document.createElement('dialog');
document.body.append(weeklyHistoryDialog);
function confirmFromWeeklyHistory(student,week){
 const dateLabel=date=>date.split('-').reverse().join('/');
 const withinWeek=date=>date>=week.week_start&&date<=week.week_end;
 const cycle=packageWindow(student);
 const withinHistory=date=>cycle?date>=cycle.start&&date<=addCalendarDays(cycle.end,7):withinWeek(date);
 const presences=cycle?packageAttendances(student):classAttendance(student,false).filter(t=>withinHistory(day(t.occurred_at)));
 const presenceDays=new Set(presences.map(t=>day(t.occurred_at)));
 const absenceLabels={absent:'Falta confirmada',excused:'Falta justificada',made_up:'Falta reposta',makeup_missed:'Falta na reposição · aula perdida'};
 const rows=[
  ...presences.map(t=>({date:day(t.occurred_at),status:'Presença confirmada',detail:new Date(t.occurred_at).toLocaleTimeString('pt-BR',{timeZone:'America/Fortaleza',hour:'2-digit',minute:'2-digit'})+' · '+(t.source==='facial'?'Facial':'Manual')})),
  ...(data.pilates_class_adjustments||[]).filter(a=>a.student_id===student.id&&withinHistory(a.class_date)&&!presenceDays.has(a.class_date)&&Object.hasOwn(absenceLabels,a.status)).map(a=>({date:a.class_date,status:absenceLabels[a.status],detail:a.note||'—'}))
 ].sort((a,b)=>a.date.localeCompare(b.date));
 weeklyHistoryDialog.setAttribute('aria-labelledby','weeklyHistoryTitle');
 const lessonLimit=monthlyLessonLimit[student.pilates_plan];
 const planLabel=pilatesPlanLabels[student.pilates_plan]||'Não cadastrado';
 const makeupStart=cycle&&[cycle.start,week.week_start].sort().at(-1);
 const makeupEnd=cycle&&[addCalendarDays(cycle.end,7),week.week_end,day(new Date())].sort()[0];
 const canConfirmMakeup=makeupStart&&makeupStart<=makeupEnd;
 weeklyHistoryDialog.innerHTML='<form method="dialog" style="grid-template-columns:minmax(0,1fr)">'+
  '<h3 id="weeklyHistoryTitle">'+(cycle?'Histórico do pacote atual':'Presenças e faltas da semana')+'</h3>'+
  '<div><p><strong>'+esc(student.name)+'</strong></p>'+
  '<p><strong>Pacote contratado:</strong> '+esc(planLabel)+(lessonLimit?' · '+lessonLimit+' aulas':'')+'</p>'+
  '<p><strong>Dias habituais de aula:</strong> '+esc(weekdayLabel(student.weekly_class_days))+'</p>'+
  (cycle?'<p>Vigência do pacote: '+esc(dateLabel(cycle.start))+' a '+esc(dateLabel(cycle.end))+'</p>':'<p>Vigência do pacote indisponível.</p>')+
  '<p>Semana em conferência: '+esc(dateLabel(week.week_start))+' a '+esc(dateLabel(week.week_end))+
  ' · '+esc(week.missing_classes)+' possível(is) falta(s)</p></div>'+
  (rows.length?'<table><thead><tr><th>Data</th><th>Situação</th><th>Detalhes</th></tr></thead><tbody>'+rows.map(row=>'<tr><td>'+esc(dateLabel(row.date))+(withinWeek(row.date)?'<br><small>Semana em conferência</small>':'')+'</td><td>'+esc(row.status)+'</td><td>'+esc(row.detail)+'</td></tr>').join('')+'</tbody></table>':'<p>Nenhuma presença ou falta com data registrada no período exibido.</p>')+
  (canConfirmMakeup?'<label>Data da reposição que o aluno faltou <input type="date" name="makeup_date" min="'+esc(makeupStart)+'" max="'+esc(makeupEnd)+'"></label>'+
   (week.missing_classes>1?'<small>As demais faltas deste resumo serão confirmadas como faltas comuns.</small>':''):'')+
  '<div class="toolbar"><button type="submit" value="cancel" class="secondary" autofocus>Voltar</button>'+
  '<button type="submit" value="confirm">Confirmar falta comum</button>'+
  (canConfirmMakeup?'<button type="submit" value="makeup">Confirmar falta na reposição</button>':'')+'</div></form>';
 weeklyHistoryDialog.returnValue='';
 const form=weeklyHistoryDialog.querySelector('form');
 let review=null;
 form.onsubmit=event=>{
  event.preventDefault();
  const action=event.submitter?.value;
  if(action==='makeup'){
   const input=form.elements.makeup_date;
   input.required=true;
   if(!input.reportValidity()){
    input.required=false;
    return;
   }
   review={makeupDate:input.value};
  }else if(action==='confirm')review={makeupDate:null};
  weeklyHistoryDialog.close();
 };
 return new Promise(resolve=>{
  weeklyHistoryDialog.addEventListener('close',()=>resolve(review),{once:true});
  weeklyHistoryDialog.showModal();
 });
}
const weeklyReviews=new Set();
document.addEventListener('click',async e=>{
 const btn=e.target.closest('[data-absence-action]');if(!btn||weeklyReasonDialog.open||weeklyHistoryDialog.open)return;
 const action=btn.dataset.absenceAction,studentId=btn.dataset.absenceStudent,weekStart=btn.dataset.absenceWeek;
 const key=studentId+'|'+weekStart;
 if(weeklyReviews.has(key))return;
 weeklyReviews.add(key);
 try{
  let note=null;
  let makeupDate=null;
  if(action==='excused'){
   const week=(data.pilates_weekly_absences||[]).find(w=>w.student_id===studentId&&w.week_start===weekStart);
   const form=weeklyReasonDialog.querySelector('form');
   const reason=form.elements.reason;
   reason.value=week?.notes||'';
   reason.setCustomValidity('');
   reason.oninput=()=>reason.setCustomValidity('');
   note=await new Promise(resolve=>{
    let submitted=null;
    form.onsubmit=event=>{
     event.preventDefault();
     const value=reason.value.trim();
     if(!value){reason.setCustomValidity('Informe o motivo.');reason.reportValidity();return;}
     submitted=value;
     weeklyReasonDialog.close();
    };
    weeklyReasonDialog.addEventListener('close',()=>resolve(submitted),{once:true});
    weeklyReasonDialog.showModal();
   });
   if(!note)return;
  }else if(btn.hasAttribute('data-review-week-history')){
   const student=data.students.find(s=>s.id===studentId);
   const week=(data.pilates_weekly_absences||[]).find(w=>w.student_id===studentId&&w.week_start===weekStart&&w.status==='pending_review');
   if(!student||!week)return;
   const review=await confirmFromWeeklyHistory(student,week);
   if(!review)return;
   makeupDate=review.makeupDate;
  }else if(!confirm('Confirmar as faltas desta semana para '+name(studentId)+'?'))return;
  btn.disabled=true;
  const rpc=makeupDate?'vitale_confirm_weekly_missed_makeup':'vitale_review_weekly_absence';
  const reviewPayload=makeupDate?{p_class_date:makeupDate}:{p_action:action,p_note:note};
  await api('/rest/v1/rpc/'+rpc,{method:'POST',body:JSON.stringify({p_student_id:studentId,p_week_start:weekStart,...reviewPayload})});
  await reload();
  notify(makeupDate?'Falta na reposição confirmada. Pendência semanal resolvida.':action==='excused'?'Falta desconsiderada com justificativa.':'Falta confirmada pelo profissional.');
 }catch(error){notify(error.message||'Não foi possível revisar a falta.');}
 finally{weeklyReviews.delete(key);btn.disabled=false;}
});
document.addEventListener('click',async e=>{
 const btn=e.target.closest('[data-archive-student]');if(!btn)return;
 const student=data.students.find(s=>s.id===btn.dataset.archiveStudent);
 if(!student||staff?.role!=='admin')return;
 const confirmation=prompt('ARQUIVAR CADASTRO (não apaga o histórico)\nAluno: '+student.name+'\nCódigo: '+student.student_code+'\n\nDigite o CÓDIGO DO ALUNO mostrado acima para confirmar.\nSe houver presenças, agenda ou vínculo facial, o sistema impedirá a operação.','');
 if(confirmation===null)return;
 if(confirmation.trim().toUpperCase()!==student.student_code)return notify('Arquivamento cancelado: o código informado não corresponde ao aluno selecionado.');
 btn.disabled=true;
 try{await api('/rest/v1/rpc/vitale_archive_student',{method:'POST',body:JSON.stringify({p_student_id:student.id,p_confirmation:'EXCLUIR',p_reason:'Cadastro duplicado'})});await reload();notify('Cadastro '+student.student_code+' arquivado. Histórico preservado.');}
 catch(err){notify('Não foi possível arquivar '+student.student_code+': '+(err.message||'erro desconhecido')+'. Confira o cadastro e tente novamente.');}
 finally{btn.disabled=false;}
});
document.addEventListener('click',async e=>{const id=e.target.dataset.present;if(!id)return;const a=data.appointments.find(a=>a.id===id);if(!a)return;if(!confirm('Confirmar presença manual de '+name(a.student_id)+' nesta aula?'))return;e.target.disabled=true;try{await api('/rest/v1/attendance',{method:'POST',body:JSON.stringify({student_id:a.student_id,appointment_id:a.id,occurred_at:new Date().toISOString(),source:'manual',recorded_by:staff.user_id})});await reload();notify('Presença confirmada.');}catch(err){notify(err.message);}finally{e.target.disabled=false;}});
$('date').onchange=render;$('search').oninput=render;$('studentCodeSearch').oninput=render;$('refresh').onclick=()=>reload().catch(e=>notify(e.message));
async function restoreSession(){
 try{const saved=JSON.parse(sessionStorage.getItem(sessionKey)||'null');if(!saved?.access_token||!saved?.refresh_token||!saved?.user?.id)return;session=saved;$('loginMessage').textContent='Restaurando sessão…';await enterWorkspace();$('loginMessage').textContent='';}
 catch(err){$('loginMessage').textContent=err.message;}
 finally{document.documentElement.classList.remove('vitale-restoring');}
}
setInterval(async()=>{
 if(!session||!staff||document.hidden||polling||document.querySelector('dialog[open]'))return;
 polling=true;try{const userId=session.user.id;const [rows,voids]=await Promise.all([allRows('attendance'),allRows('attendance_voids')]);if(session?.user.id!==userId)return;if(JSON.stringify(rows)!==JSON.stringify(data.attendance)||JSON.stringify(voids)!==JSON.stringify(data.attendance_voids)){data.attendance=rows;data.attendance_voids=voids;render();}}catch(err){notify(err.message);}finally{polling=false;}
},5000);
restoreSession();

function applyRoles(){document.querySelectorAll('[data-roles]').forEach(el=>el.classList.toggle('hidden',!el.dataset.roles.split(',').includes(staff?.role)));const previousView=sessionStorage.getItem(viewKey)||'agenda';const target=document.querySelector('[data-view="'+previousView+'"]');(target&&(!target.dataset.roles||target.dataset.roles.split(',').includes(staff?.role))?target:document.querySelector('[data-view=agenda]')).click();}
export {api,esc,day,today,notify,reload,allRows};
export const currentStaff=()=>staff;
export const currentData=()=>data;
export const isTestStudent=student=>student.student_code==='VT-28472R';
import('./management.mjs?v=20261216-finance-columns');
import('./training.mjs');
window.addEventListener('vitale:team',()=>reload().catch(e=>notify(e.message)));

function studentAge(birth){if(!birth)return '—';const [y,m,d]=birth.split('-').map(Number),[ty,tm,td]=day(new Date()).split('-').map(Number);return `${ty-y-((tm<m||tm===m&&td<d)?1:0)} anos`;}
function updateStudentFields(){
 const isPhysio=$('studentActivity').value==='Fisioterapia';
 const isDaily=$('pilatesPlan').value==='daily';
 $('studentSchedule').classList.toggle('hidden',isPhysio);
 for(const id of ['planDatesLabel','planExpiryLabel'])$(id).classList.toggle('hidden',isPhysio||isDaily);
 $('planStatus').textContent=isDaily
  ? 'Lance cada pagamento manualmente em Financeiro → Lançar pagamento.'
  : 'Escolha o plano contratado. O teste conta duas aulas agendadas.';
 $('physioFirstVisitLabel').classList.toggle('hidden',!isPhysio);
 $('physioFirstVisit').disabled=!isPhysio;
 $('patientPaymentFields').classList.toggle('hidden',$('studentActivity').value!=='Fisioterapia');$('pilatesPlanLabel').classList.toggle('hidden',$('studentActivity').value!=='Pilates');$('pilatesReasonLabel').classList.toggle('hidden',$('studentActivity').value!=='Pilates');$('studentAge').textContent=$('studentBirthDate').value?studentAge($('studentBirthDate').value):'Idade calculada pela data de nascimento.';}
function openStudent(student=null,initialActivity='Pilates'){if(staff?.role==='professional')return;const form=$('studentForm');form.reset();fillPilatesSchedule($('studentScheduleDays'),student);if(!student)form.elements.activity.value=initialActivity;form.elements.id.value=student?.id||'';form.dataset.mode=student?'edit':'create';if(!student)form.elements.plan_started_on.value=day(new Date());$('studentResponsibleTeacher').innerHTML='<option value="">Não definido</option>'+data.professionals.filter(p=>p.active).map(p=>'<option value="'+p.user_id+'">'+esc(p.name)+'</option>').join('');if(student)for(const field of ['id','name','phone','activity','birth_date','address','health_conditions','pilates_reason','pilates_plan','responsible_professional_id','plan_started_on','plan_expires_on','payment_method','payment_installments','payment_notes','physio_first_visit_on'])form.elements[field].value=student[field]||'';if(student?.activity==='Fisioterapia'&&!student.payment_installments)form.elements.payment_installments.value='1';$('studentDialogTitle').textContent=student?(student.activity==='Fisioterapia'?'Editar paciente':'Editar aluno'):(initialActivity==='Fisioterapia'?'Cadastrar paciente':'Cadastrar aluno');$('studentBirthDate').max=day(new Date());$('physioFirstVisit').max=day(new Date());updateStudentFields();const used=student?.test_plan_started_at?data.attendance.filter(a=>a.student_id===student.id&&a.appointment_id&&a.occurred_at>=student.test_plan_started_at).length:0;$('planStatus').textContent=student?.pilates_plan==='test_2'?`Teste: ${Math.max(0,2-used)} de 2 aulas disponíveis.` :$('planStatus').textContent;$('studentDialog').showModal();}
$('pilatesPlan').onchange=updateStudentFields;$('studentActivity').onchange=updateStudentFields;$('studentBirthDate').oninput=updateStudentFields;
document.addEventListener('click',e=>{const button=e.target.closest('[data-edit-student]');if(!button)return;const student=data.students.find(s=>s.id===button.dataset.editStudent);if(student)openStudent(student);});

const studentInfoDialog=document.createElement('dialog');
studentInfoDialog.id='studentInfoDialog';
studentInfoDialog.style.width='min(720px,95vw)';
document.body.append(studentInfoDialog);
function showStudentInfo(student){
 const plans={monthly_1:'Mensal · 1x por semana · R$ 140,00',monthly_2:'Mensal · 2x por semana · R$ 160,00',monthly_3:'Mensal · 3x por semana · R$ 190,00',test_2:'Teste · pacote de 2 aulas',daily:'Diária'};
 const used=student.test_plan_started_at?data.attendance.filter(a=>a.student_id===student.id&&a.appointment_id&&a.occurred_at>=student.test_plan_started_at).length:0;
 const fields=[[student.activity==='Fisioterapia'?'Código do paciente':'Código do aluno',student.student_code],['Telefone',student.phone],['Data de nascimento',student.birth_date?student.birth_date.split('-').reverse().join('/'):''],['Idade',studentAge(student.birth_date)],['Atividade',student.activity],['Primeiro atendimento de fisioterapia',student.physio_first_visit_on?.split('-').reverse().join('/')],['Profissional responsável',data.professionals.find(p=>p.user_id===student.responsible_professional_id)?.name],['Endereço',student.address],['Doenças ou condições informadas',student.health_conditions],...(student.activity==='Pilates'?[['Plano',plans[student.pilates_plan]||'Não definido'],['Dias habituais de aula',weekdayLabel(student.weekly_class_days)],['Motivo da procura',student.pilates_reason],...(student.pilates_plan==='test_2'?[['Aulas disponíveis',Math.max(0,2-used)+' de 2']]:[])]:[['Forma de pagamento prevista',student.payment_method],['Parcelas previstas',student.payment_installments],['Observações financeiras',student.payment_notes]])];
 studentInfoDialog.innerHTML='<h2>'+esc(student.name)+'</h2><dl>'+fields.map(([label,value])=>'<dt style="font-weight:600;margin-top:16px">'+esc(label)+'</dt><dd style="margin:6px 0;white-space:pre-wrap;overflow-wrap:anywhere">'+esc(value||'Não informado')+'</dd>').join('')+'</dl><div style="display:flex;gap:12px;margin-top:24px;flex-wrap:wrap">'+studentPaymentButton(student)+(staff?.role!=='professional'?'<button id="editStudentInfo">Editar cadastro</button>':'')+(student.activity==='Pilates'?'<button type="button" class="secondary" id="editStudentWeekdays">Editar dias de aula</button>':'')+'<button class="secondary" id="closeStudentInfo">Fechar</button></div>';
 studentInfoDialog.querySelector('#closeStudentInfo').onclick=()=>studentInfoDialog.close();
 const daysButton=studentInfoDialog.querySelector('#editStudentWeekdays');if(daysButton)daysButton.onclick=()=>{studentInfoDialog.close();openWeekdaysDialog(student);};
 const edit=studentInfoDialog.querySelector('#editStudentInfo');if(edit)edit.onclick=()=>{studentInfoDialog.close();openStudent(student);};
 studentInfoDialog.showModal();
}
document.addEventListener('click',e=>{const button=e.target.closest('[data-view-student]');if(!button)return;const student=data.students.find(s=>s.id===button.dataset.viewStudent);if(student)showStudentInfo(student);});

const monthlyLessonLimit={monthly_1:4,monthly_2:8,monthly_3:12};
const pilatesPlanLabels={
 monthly_1:'Mensal · 1x por semana',
 monthly_2:'Mensal · 2x por semana',
 monthly_3:'Mensal · 3x por semana',
 test_2:'Teste · 2 aulas',
 daily:'Diária'
};
function addCalendarDays(iso,days){const d=new Date(iso+'T12:00:00Z');d.setUTCDate(d.getUTCDate()+days);return d.toISOString().slice(0,10);}
function monthlyPackageDateMessage(minimumEnd){
 return 'O pacote mensal precisa de pelo menos 30 dias, contando o dia inicial. Vencimento mínimo: '+minimumEnd.split('-').reverse().join('/')+'.';
}
function packageWindow(student){
 if(!monthlyLessonLimit[student.pilates_plan])return null;
 const start=student.plan_started_on;
 if(!start)return null;
 return {start,end:student.plan_expires_on||addCalendarDays(start,29)};
}
function suggestedRenewalStart(student){
 const end=packageWindow(student)?.end;
 return end?addCalendarDays(end,1):day(new Date());
}
function packageUsage(student){
 const window=packageWindow(student);
 if(!window)return {lessons:[],makeups:[],remaining:0,lostMakeups:0};
 const total=monthlyLessonLimit[student.pilates_plan];
 const graceEnd=addCalendarDays(window.end,7);
 const lostMakeups=(data.pilates_class_adjustments||[]).filter(a=>a.student_id===student.id&&
  a.status==='makeup_missed'&&a.class_date>=window.start&&a.class_date<=graceEnd).length;
 const dates=new Set();
 const eligible=classAttendance(student).sort((a,b)=>a.occurred_at.localeCompare(b.occurred_at)).filter(t=>{
  const date=day(t.occurred_at);
  if(date<window.start||date>graceEnd||dates.has(date))return false;
  dates.add(date);
  return true;
 });
 const regular=eligible.filter(t=>day(t.occurred_at)<=window.end);
 const makeups=eligible.filter(t=>day(t.occurred_at)>window.end)
  .slice(0,Math.max(0,Math.min(total-regular.length-lostMakeups,total/4-lostMakeups)));
 const lessons=regular.concat(makeups);
 const today=day(new Date());
 const remaining=today<window.start||today>graceEnd?0:
  Math.max(0,Math.min(total-lessons.length-lostMakeups,today>window.end?total/4-makeups.length-lostMakeups:total));
 return {lessons,makeups,remaining,lostMakeups};
}
function packageAttendances(student){return packageUsage(student).lessons;}
function classAttendance(student,current=true){return data.attendance.filter(t=>!(data.attendance_voids||[]).some(v=>v.attendance_id===t.id)&&t.student_id===student.id&&(!current||student.pilates_plan!=='test_2'||t.occurred_at>=student.test_plan_started_at));}
function teacher(a){return data.professionals.find(p=>p.user_id===a?.professional_id)?.name||'Professor não informado';}
function classAppointments(student){return data.appointments.filter(a=>a.student_id===student.id&&a.activity==='Pilates'&&a.status!=='cancelled'&&(student.pilates_plan==='test_2'?a.ends_at>=student.test_plan_started_at:day(a.starts_at).slice(0,7)===day(new Date()).slice(0,7))).sort((a,b)=>a.starts_at.localeCompare(b.starts_at));}
const weekdayNames=['Segunda','Terça','Quarta','Quinta','Sexta','Sábado'];
const weekdayLabel=days=>Array.isArray(days)&&days.length?days.map(n=>weekdayNames[n-1]||'?').join(', '):'Não definidos';
const weekdaysDialog=document.createElement('dialog');
weekdaysDialog.id='weekdaysDialog';
weekdaysDialog.style.cssText='width:min(520px,calc(100vw - 32px));box-sizing:border-box;border:1px solid #d7e2dc;border-radius:16px;padding:24px;box-shadow:0 20px 65px #0003;max-height:90vh;overflow:auto';
document.body.append(weekdaysDialog);
function openWeekdaysDialog(student){
 const limit={monthly_1:1,monthly_2:2,monthly_3:3}[student.pilates_plan];
 if(!limit)return notify('Defina primeiro um plano de Pilates com frequência semanal.');
 const current=new Set(student.weekly_class_days||[]);
 weekdaysDialog.innerHTML='<form id="weekdaysForm" style="display:flex!important;flex-direction:column!important;grid-template-columns:none!important;align-items:stretch!important;gap:0!important;width:100%;margin:0">'+
 '<h2 style="display:block;width:100%;margin:0 0 6px;font-size:22px">Dias de aula</h2>'+
 '<p style="display:block;margin:0 0 8px"><strong>'+esc(student.name)+'</strong> · '+limit+'x por semana</p>'+
 '<p style="display:block;color:#52665d;margin:0 0 12px">Selecione exatamente '+limit+' dia(s) habitual(is). Esses dias serão considerados na conferência de faltas.</p>'+
 '<div role="group" aria-label="Dias da semana" style="display:grid!important;grid-template-columns:repeat(3,minmax(0,1fr))!important;gap:10px;width:100%;margin:8px 0 14px">'+weekdayNames.map((name,i)=>'<label style="box-sizing:border-box;min-width:0;border:1px solid #cbd9d1;border-radius:12px;padding:10px 8px;display:flex!important;flex-direction:row!important;align-items:center;justify-content:center;gap:6px;cursor:pointer;background:'+(current.has(i+1)?'#e8f4ec':'#fff')+'"><input type="checkbox" name="weekday" value="'+(i+1)+'" '+(current.has(i+1)?'checked':'')+' style="width:16px;height:16px;flex:none;margin:0"><span style="font-size:13px;white-space:nowrap">'+name+'</span></label>').join('')+'</div>'+
 '<p id="weekdaySelectionStatus" role="status" style="display:block;margin:0 0 12px;font-weight:600">Selecionados: '+current.size+' de '+limit+'</p>'+
 '<div style="display:flex!important;flex-direction:row!important;align-items:center;justify-content:flex-end;gap:10px;flex-wrap:wrap;width:100%;margin-top:10px"><button type="button" class="secondary" id="clearWeekdays">Limpar</button><button type="button" class="secondary" id="cancelWeekdays">Cancelar</button><button type="submit" id="saveWeekdays" '+(current.size===limit?'':'disabled')+'>Salvar dias</button></div></form>';
 const form=weekdaysDialog.querySelector('form'),checks=[...form.querySelectorAll('input[name="weekday"]')];
 const refresh=()=>{const count=checks.filter(x=>x.checked).length;form.querySelector('#weekdaySelectionStatus').textContent='Selecionados: '+count+' de '+limit;form.querySelector('#saveWeekdays').disabled=count!==limit;checks.forEach(x=>{x.closest('label').style.background=x.checked?'#e8f4ec':'#fff';});};
 checks.forEach(x=>x.addEventListener('change',refresh));
 form.querySelector('#cancelWeekdays').onclick=()=>weekdaysDialog.close();
 form.querySelector('#clearWeekdays').onclick=()=>{checks.forEach(x=>x.checked=false);refresh();};
 form.onsubmit=async e=>{
  e.preventDefault();
  const days=checks.filter(x=>x.checked).map(x=>Number(x.value));
  if(days.length!==limit)return notify('Selecione exatamente '+limit+' dia(s) para este plano.');
  const save=form.querySelector('#saveWeekdays');save.disabled=true;save.textContent='Salvando…';
  try{await api('/rest/v1/rpc/vitale_set_student_weekdays',{method:'POST',body:JSON.stringify({p_student_id:student.id,p_days:days})});weekdaysDialog.close();await reload();notify('Dias de aula atualizados: '+weekdayLabel(days)+'.');}
  catch(err){notify(err.message||'Não foi possível salvar os dias.');}
  finally{save.disabled=false;save.textContent='Salvar dias';}
 };
 weekdaysDialog.showModal();
}
document.addEventListener('click',e=>{
 const btn=e.target.closest('[data-edit-weekdays]');if(!btn)return;
 const s=data.students.find(x=>x.id===btn.dataset.editWeekdays);
 if(!s||!s.active)return;
 if(staff?.role==='professional'&&s.responsible_professional_id!==session?.user?.id)return notify('Somente o profissional responsável pode alterar estes dias.');
 openWeekdaysDialog(s);
});
// Formulário de histórico: calendário nativo, horário e mensagens de erro visíveis.
// Uma unica instancia do modal: remove instancias obsoletas da interface,
// sem tocar em cadastros, presencas ou faltas armazenados no banco.
document.querySelectorAll('dialog#vitaleHistoryDialog').forEach(d=>{if(d.open)d.close();d.remove();});
const historyDialog=document.createElement('dialog');
historyDialog.id='vitaleHistoryDialog';
historyDialog.style.cssText='width:min(440px,94vw);border:1px solid #d5e1da;border-radius:14px;padding:24px;box-shadow:0 20px 65px #173c2c33';
historyDialog.innerHTML='<form id="vitaleHistoryForm" novalidate style="display:grid;gap:14px"><h3 id="vitaleHistoryTitle" style="margin:0">Registro de aula</h3><p id="vitaleHistoryStudent" style="margin:0"></p><label style="display:grid;gap:6px">Data da aula<input id="vitaleHistoryDate" type="text" inputmode="numeric" placeholder="DD/MM/AAAA" maxlength="10" autocomplete="off" required style="padding:10px;border:1px solid #ccd8d0;border-radius:8px"></label><label id="vitaleHistoryTimeWrap" style="display:grid;gap:6px">Horário real da presença<input id="vitaleHistoryTime" type="time" step="60" style="padding:10px;border:1px solid #ccd8d0;border-radius:8px"></label><label id="vitaleHistoryStatusWrap" style="display:none;gap:6px">Situação<select id="vitaleHistoryStatus" style="padding:10px;border:1px solid #ccd8d0;border-radius:8px"><option value="makeup_missed">Falta na reposição · perde esta aula</option><option value="absent">Falta confirmada</option><option value="excused">Falta justificada</option><option value="made_up">Aula reposta</option></select></label><label id="vitaleHistoryMakeupWrap" style="display:none;gap:6px">Data da reposição<input id="vitaleHistoryMakeup" type="date" style="padding:10px;border:1px solid #ccd8d0;border-radius:8px"></label><label id="vitaleHistoryNoteWrap" style="display:none;gap:6px">Observação (opcional)<textarea id="vitaleHistoryNote" rows="2"></textarea></label><p id="vitaleHistoryError" role="alert" style="color:#b42318;margin:0;white-space:pre-wrap"></p><div style="display:flex;gap:10px;justify-content:flex-end"><button id="vitaleHistoryCorrect" type="button" class="secondary" style="display:none;color:#a52828">Corrigir presença manual para falta</button><button id="vitaleHistoryCancel" type="button" class="secondary">Cancelar</button><button id="vitaleHistorySave" type="button">Confirmar</button></div></form>';
document.body.append(historyDialog);
// Vincula o envio diretamente ao formulario. Nao depende de onsubmit (que pode ficar nulo).
historyDialog.querySelector('form').addEventListener('submit',e=>{e.preventDefault();handleHistorySubmit(e);});
let historyContext=null;
let historyCorrectionController=null;
const historyField=id=>document.getElementById(id);
const formatHistoryDate=value=>{
 const digits=String(value||'').replace(/\D/g,'').slice(0,8);
 return [digits.slice(0,2),digits.slice(2,4),digits.slice(4,8)].filter(Boolean).join('/');
};
historyField('vitaleHistoryDate').addEventListener('input',e=>{
 const input=e.currentTarget;
 const before=input.selectionStart||0;
 const digitsBefore=input.value.slice(0,before).replace(/\D/g,'').length;
 input.value=formatHistoryDate(input.value);
 let pos=0,count=0;
 while(pos<input.value.length&&count<digitsBefore){if(/\d/.test(input.value[pos]))count++;pos++;}
 input.setSelectionRange(pos,pos);
});
document.addEventListener('input',e=>{
 if(e.target?.id==='vitaleHistoryDate')e.target.value=formatHistoryDate(e.target.value);
},true);
document.addEventListener('change',e=>{
 if(e.target?.id==='vitaleHistoryDate')e.target.value=formatHistoryDate(e.target.value);
},true);
document.addEventListener('focusout',e=>{
 if(e.target?.id==='vitaleHistoryDate')e.target.value=formatHistoryDate(e.target.value);
},true);
// Captura no window antes de handlers globais, mesmo se o dialogo for recriado.
let historySubmissionInFlight=false;
window.addEventListener('click',async e=>{
 const button=e.target instanceof Element?e.target.closest('#vitaleHistoryCancel,#vitaleHistorySave'):null;
 if(!button||!button.closest('#vitaleHistoryDialog'))return;
 e.preventDefault();
 e.stopPropagation();
 if(button.id==='vitaleHistoryCancel'){
  if(historySubmissionInFlight)return;
  historyDialog.close();
  return;
 }
 if(historySubmissionInFlight){
  historyField('vitaleHistoryError').textContent='Registro anterior em andamento. Aguarde a resposta antes de tentar novamente.';
  return;
 }
 const error=historyField('vitaleHistoryError');
 const originalLabel=button.textContent;
 error.textContent='Clique recebido. Iniciando validacao...';
 button.textContent='Processando...';
 button.disabled=true;
 historySubmissionInFlight=true;
 console.info('[Vitale] Confirmar acionado; iniciando validacao de presenca manual');
 try{await handleHistorySubmit(e);}
 catch(err){
  error.textContent='Erro inesperado: '+(err?.message||String(err));
  console.error('[Vitale] Falha no registro manual',err);
 }
 finally{
  historySubmissionInFlight=false;
  button.disabled=false;
  button.textContent=originalLabel;
  if(historyDialog.open&&error.textContent==='Clique recebido. Iniciando validacao...'){
   error.textContent='A rotina retornou sem confirmar o registro. Confira o Console e a aba Network.';
  }
 }
},true);
historyField('vitaleHistoryStatus').onchange=()=>{
 historyField('vitaleHistoryMakeupWrap').style.display=historyField('vitaleHistoryStatus').value==='made_up'?'grid':'none';
};
document.addEventListener('click',e=>{
 const btn=e.target.closest('[data-daily-absence],[data-manual-history],[data-edit-daily-absence]');if(!btn)return;
 const id=btn.dataset.dailyAbsence||btn.dataset.manualHistory||btn.dataset.editDailyAbsence;
 const student=data.students.find(s=>s.id===id);if(!student)return;
 const isPresence=!!btn.dataset.manualHistory;
 const old=(data.pilates_class_adjustments||[]).find(a=>a.student_id===id&&a.class_date===btn.dataset.absenceDate);
 if(historyCorrectionController)historyCorrectionController.abort();historyCorrectionController=new AbortController();
 historyContext={id,isPresence};
 historyField('vitaleHistoryTitle').textContent=isPresence?'Registrar presença manual':btn.dataset.editDailyAbsence?'Editar falta':'Registrar falta';
 historyField('vitaleHistoryStudent').textContent=student.name;
 historyField('vitaleHistoryDate').value=btn.dataset.absenceDate?btn.dataset.absenceDate.split('-').reverse().join('/'):'';
 // A vigencia e validada no submit, sem depender da interpretacao do input date pelo navegador.
 historyField('vitaleHistoryTime').value='';
 historyField('vitaleHistoryTimeWrap').style.display=isPresence?'grid':'none';
 historyField('vitaleHistoryTime').required=isPresence;
 historyField('vitaleHistoryStatusWrap').style.display=isPresence?'none':'grid';
 historyField('vitaleHistoryNoteWrap').style.display=isPresence?'none':'grid';
 historyField('vitaleHistoryStatus').querySelector('[value=makeup_missed]').hidden=!monthlyLessonLimit[student.pilates_plan];
 historyField('vitaleHistoryStatus').value=old?.status||'absent';
 historyField('vitaleHistoryMakeup').value=old?.makeup_date||'';
 historyField('vitaleHistoryNote').value=old?.note||'';
 historyField('vitaleHistoryError').textContent='';
 historyField('vitaleHistoryStatus').dispatchEvent(new Event('change'));
 const correctBtn=historyField('vitaleHistoryCorrect');
 const currentIso=()=>{const m=/^(\d{2})\/(\d{2})\/(\d{4})$/.exec(historyField('vitaleHistoryDate').value);return m?m[3]+'-'+m[2]+'-'+m[1]:null;};
 const refreshCorrection=()=>{const iso=currentIso();const manual=data.attendance.find(a=>a.student_id===id&&a.source==='manual'&&day(a.occurred_at)===iso);correctBtn.style.display=staff?.role==='admin'&&!isPresence&&manual?'inline-block':'none';};
 historyField('vitaleHistoryDate').addEventListener('input',refreshCorrection,{signal:historyCorrectionController.signal});
 refreshCorrection();
 correctBtn.onclick=async()=>{
  const iso=currentIso();const expected=iso?.split('-').reverse().join('/');
  if(!iso||!data.attendance.some(a=>a.student_id===id&&a.source==='manual'&&day(a.occurred_at)===iso)){historyField('vitaleHistoryError').textContent='Não existe presença manual nesta data.';return;}
  const reason=prompt('Motivo da correção da presença manual de '+student.name+' em '+expected+' (mínimo 8 caracteres):','Presença manual lançada por engano; aluna faltou.');
  if(!reason||reason.trim().length<8)return;
  if(!confirm('Confirmar correção de PRESENÇA MANUAL para FALTA de '+student.name+' em '+expected+'? O registro original ficará guardado na auditoria.'))return;
  correctBtn.disabled=true;
  try{
   const result=await api('/rest/v1/rpc/vitale_correct_manual_presence_to_absence',{method:'POST',body:JSON.stringify({p_student_id:id,p_class_date:iso,p_reason:reason.trim()})});
   if(!result?.corrected)throw Error('O banco não confirmou a correção.');
   await reload();historyDialog.close();notify('Presença manual corrigida para falta. Histórico original preservado na auditoria.');
  }catch(err){historyField('vitaleHistoryError').textContent=err.message||'Falha ao corrigir presença.';correctBtn.disabled=false;}
 };
 // Reanexa o dialogo caso um render anterior o tenha removido do DOM.
 // Nunca remove o proprio dialogo nem altera dados persistidos.
 if(!historyDialog.isConnected)document.body.appendChild(historyDialog);
 try{
  document.querySelectorAll('dialog[open]').forEach(d=>{if(d!==historyDialog)d.close();});
  if(!historyDialog.open)historyDialog.showModal();
 }catch(err){
  console.error('[Vitale] Erro ao abrir registro manual',err);
  notify('Não foi possível abrir o registro: '+(err?.message||String(err)));
 }
});
async function handleHistorySubmit(e){
 e.preventDefault();
 if(!historyContext){historyField('vitaleHistoryError').textContent='Aluno não selecionado. Feche e abra o formulário.';return;}
 const {id,isPresence}=historyContext;
 const dateInput=historyField('vitaleHistoryDate');
 const dateOriginal=String(dateInput.value||'').trim();
 // Aceita DD/MM/AAAA, D/M/AAAA, DDMMAAAA e AAAA-MM-DD sem depender do locale do navegador.
 const dateMatch=/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(dateOriginal)
  || /^(\d{2})(\d{2})(\d{4})$/.exec(dateOriginal.replace(/\D/g,''));
 const isoMatch=/^(\d{4})-(\d{2})-(\d{2})$/.exec(dateOriginal);
 const year=Number(isoMatch?isoMatch[1]:dateMatch?.[3]);
 const month=Number(isoMatch?isoMatch[2]:dateMatch?.[2]);
 const dayOfMonth=Number(isoMatch?isoMatch[3]:dateMatch?.[1]);
 const calendarDate=new Date(Date.UTC(year,month-1,dayOfMonth,12));
 const validDate=Boolean((dateMatch||isoMatch)&&year>=1900&&year<=2100&&month>=1&&month<=12&&dayOfMonth>=1&&dayOfMonth<=31
  &&calendarDate.getUTCFullYear()===year&&calendarDate.getUTCMonth()+1===month&&calendarDate.getUTCDate()===dayOfMonth);
 const date=validDate?[year,String(month).padStart(2,'0'),String(dayOfMonth).padStart(2,'0')].join('-'):'';
 if(validDate)dateInput.value=String(dayOfMonth).padStart(2,'0')+'/'+String(month).padStart(2,'0')+'/'+year;
 const time=historyField('vitaleHistoryTime').value;
 const status=historyField('vitaleHistoryStatus').value;
 const makeupDate=status==='made_up'?historyField('vitaleHistoryMakeup').value:null;
 const note=historyField('vitaleHistoryNote').value;
 const error=historyField('vitaleHistoryError');
 if(!validDate){error.textContent='Data inválida: '+dateOriginal+'. Informe DD/MM/AAAA (ex.: 19/10/2026).';notify(error.textContent);return;}
 if(isPresence&&!time){error.textContent='Informe o horário real da presença.';notify(error.textContent);return;}
 if(isPresence){
  const student=data.students.find(s=>s.id===id);
  if(!student){error.textContent='Aluno não encontrado na sessão atual. Atualize a página.';notify(error.textContent);return;}
  if((student.plan_started_on&&date<student.plan_started_on)||(student.plan_expires_on&&date>addCalendarDays(student.plan_expires_on,monthlyLessonLimit[student.pilates_plan]?7:0))){
   error.textContent='Data fora da vigência e do prazo de reposição do pacote.';
   notify(error.textContent);return;
  }
  const requestedAt=new Date(date+'T'+time+':00-03:00');
  if(!Number.isFinite(requestedAt.getTime())||requestedAt.getTime()>Date.now()+120000){
   error.textContent='Data ou horário inválido ou futuro. Confira o preenchimento.';notify(error.textContent);return;
  }
 }
 if(!isPresence&&status==='made_up'&&!makeupDate){error.textContent='Selecione a data da reposição.';return;}
 const save=historyField('vitaleHistorySave');
 error.textContent='Enviando registro ao Supabase...';
 save.disabled=true;
 try{
  let presenceResult=null;
  if(isPresence){
   presenceResult=await api('/rest/v1/rpc/vitale_record_historical_presence',{method:'POST',body:JSON.stringify({p_student_id:id,p_date:date,p_time:time.length===5?time+':00':time})});
   if(presenceResult?.saved!==true||!presenceResult.attendance_id)throw Error('O banco não confirmou a presença. Nenhum sucesso foi informado.');
  }
  else await api('/rest/v1/rpc/vitale_set_class_adjustment',{method:'POST',body:JSON.stringify({p_student_id:id,p_class_date:date,p_status:status,p_makeup_date:makeupDate,p_note:note})});
  await reload();
  if(isPresence){
   const recorded=data.attendance.some(a=>a.id===presenceResult.attendance_id&&a.student_id===id&&day(a.occurred_at)===date);
   if(!recorded)throw Error('O servidor respondeu, mas a presença não apareceu no histórico. Nenhuma confirmação foi emitida. Confira o registro facial antes de tentar novamente.');
  }else{
   const saved=(data.pilates_class_adjustments||[]).some(a=>a.student_id===id&&a.class_date===date&&a.status===status);
   if(!saved)throw Error('A falta não apareceu no histórico após a gravação.');
  }
  historyDialog.close();notify(isPresence?'Presença confirmada no histórico.':status==='makeup_missed'?'Falta na reposição confirmada. Uma aula foi perdida.':'Falta confirmada no histórico.');
 }catch(err){
  const message=err?.message||'Não foi possível salvar o registro.';
  // A RPC pode devolver duplicidade apos uma tentativa anterior ter sido gravada.
  // Reconsulta o historico sem reenviar nem criar outra presenca.
  if(isPresence&&/j[aá] existe presen[cç]a|duplicate|duplicad|unique/i.test(message)){
   try{
    await reload();
    const exists=data.attendance.some(a=>a.student_id===id&&day(a.occurred_at)===date);
    if(exists){
     historyDialog.close();
     notify('Presença já registrada em '+date.split('-').reverse().join('/')+'. Nenhum registro duplicado foi criado.');
     return;
    }
   }catch(checkError){console.warn('[Vitale] Falha ao conferir presença existente',checkError);}
  }
  error.textContent=message;
  notify('Falha no registro: '+error.textContent);
 }
 finally{save.disabled=false;}
}

const editFacialDialog=document.createElement('dialog');
editFacialDialog.style.cssText='width:min(430px,94vw);border:1px solid #d5e1da;border-radius:14px;padding:24px;box-shadow:0 20px 65px #173c2c33';
editFacialDialog.innerHTML='<form id="editFacialForm" style="display:grid;gap:14px"><h3>Editar ID facial</h3><p id="editFacialName"></p><p id="editFacialCurrent"></p><label>ID no Control iD<input id="editFacialId" type="number" min="1" step="1" required style="display:block;width:100%;padding:10px"></label><p style="font-size:13px">Confirme o ID no aparelho. IDs já vinculados a outros alunos serão bloqueados. A biometria do equipamento não será alterada.</p><p id="editFacialError" role="alert" style="color:#b42318"></p><div style="display:flex;gap:10px"><button type="button" class="secondary" id="editFacialCancel">Cancelar</button><button id="editFacialSave" type="submit">Salvar ID facial</button></div></form>';
document.body.append(editFacialDialog);
let editFacialStudent=null;
$('editFacialCancel').onclick=()=>editFacialDialog.close();
document.addEventListener('click',async e=>{
 const b=e.target.closest('[data-edit-facial]');if(!b)return;
 if(staff?.role!=='admin')return notify('Acesso restrito ao administrador.');
 const s=data.students.find(s=>s.id===b.dataset.editFacial);if(!s)return;
 editFacialStudent=s.id;
 $('editFacialName').textContent=s.name;
 $('editFacialCurrent').textContent='Consultando vínculo atual…';
 $('editFacialId').value='';
 $('editFacialError').textContent='';
 editFacialDialog.showModal();
 try{
  const rows=await api('/rest/v1/rpc/vitale_facial_roster',{method:'POST',body:'{}'});
  const current=(Array.isArray(rows)?rows:[]).find(r=>r.student_id===s.id);
  $('editFacialCurrent').textContent=current?'ID atual: '+current.user_id:'Sem ID facial vinculado';
  if(current)$('editFacialId').value=current.user_id;
 }catch(err){$('editFacialError').textContent='Falha ao consultar: '+err.message;}
});
$('editFacialForm').onsubmit=async e=>{
 e.preventDefault();
 if(staff?.role!=='admin'||!editFacialStudent)return;
 const id=Number($('editFacialId').value);
 if(!Number.isSafeInteger(id)||id<1){$('editFacialError').textContent='Informe um ID inteiro e positivo.';return;}
 $('editFacialSave').disabled=true;
 try{
  const confirmation=prompt('ATENÇÃO: a alteração do ID facial exige autorização. Digite exatamente ALTERAR:');
  if(confirmation!=='ALTERAR')throw Error('Alteração facial cancelada.');
  await api('/rest/v1/rpc/vitale_update_student_facial',{method:'POST',body:JSON.stringify({p_student_id:editFacialStudent,p_user_id:id,p_confirmation:confirmation})});
  editFacialDialog.close();await loadFacialRoster();
  notify('ID facial atualizado. Confira o vínculo no equipamento.');
 }catch(err){$('editFacialError').textContent=err.message||'Falha ao salvar.';}
 finally{$('editFacialSave').disabled=false;}
};
// Concilia faltas datadas com apuracoes semanais sem inventar datas nem duplicar semanas.
function absenceReconciliation(student,window,attendance){
 const individual=(data.pilates_class_adjustments||[]).filter(a=>a.student_id===student.id&&['absent','excused','made_up'].includes(a.status)&&(!window||a.class_date>=window.start&&a.class_date<=window.end)&&!attendance.some(t=>day(t.occurred_at)===a.class_date));
 const weekly=(data.pilates_weekly_absences||[]).filter(w=>w.student_id===student.id&&w.status==='reviewed'&&(!window||w.week_start<=window.end&&w.week_end>=window.start));
 const groups=new Map();
 for(const w of weekly){const key=w.week_start+'|'+w.week_end;const current=groups.get(key);if(!current||w.missing_classes>current.missing_classes)groups.set(key,w);}
 const dated=(data.pilates_class_adjustments||[]).filter(a=>a.student_id===student.id&&a.status==='makeup_missed'&&
  (!window||(a.class_date>=window.start&&a.class_date<=addCalendarDays(window.end,7))));
 const confirmedWithoutDate=[...groups.values()].map(week=>{
  const matched=individual.concat(dated).filter(a=>a.class_date>=week.week_start&&a.class_date<=week.week_end).length;
  return {...week,missing_classes:Math.max(0,Number(week.missing_classes||0)-matched)};
 }).filter(week=>week.missing_classes>0);
 const undated=confirmedWithoutDate.reduce((sum,week)=>sum+week.missing_classes,0);
 return {individual,undated,total:individual.length+undated,confirmedWithoutDate};
}
function renderRenewals(){
 const month=$('renewalMonth').value;
 const currentDate=day(new Date());
 const students=data.students.filter(student=>student.active&&student.activity==='Pilates'&&
  !isTestStudent(student)&&(staff?.role!=='professional'||student.responsible_professional_id===session?.user?.id));
 const professionals=new Map(data.professionals.map(p=>[p.user_id,p.name]));
 const filter=$('renewalProfessional');
 const canFilter=staff?.role==='admin'||staff?.role==='reception';
 const selected=filter.value;
 if(canFilter){
  const ids=[...new Set(students.map(s=>s.responsible_professional_id).filter(Boolean))];
  ids.sort((a,b)=>(professionals.get(a)||'').localeCompare(professionals.get(b)||'','pt-BR'));
  filter.innerHTML='<option value="">Todos os profissionais</option><option value="unassigned">Sem profissional vinculado</option>'+
   ids.map(id=>`<option value="${esc(id)}">${esc(professionals.get(id)||'Profissional não listado')}</option>`).join('');
  filter.value=selected==='unassigned'||ids.includes(selected)?selected:'';
 }
 const rows=students.filter(s=>!canFilter||!filter.value||
  (filter.value==='unassigned'?!s.responsible_professional_id:s.responsible_professional_id===filter.value))
  .map(student=>({student,window:packageWindow(student)}))
  .filter(({window})=>window&&window.end.slice(0,7)===month)
  .sort((a,b)=>a.window.end.localeCompare(b.window.end)||a.student.name.localeCompare(b.student.name,'pt-BR'));
 $('renewalCount').textContent=month?rows.length+' pacote(s) com vencimento no mês.':'Selecione um mês.';
 $('renewalRows').innerHTML=rows.map(({student,window})=>{
  const total=monthlyLessonLimit[student.pilates_plan];
  const usage=packageUsage(student);
  const remaining=usage.remaining;
  const status=usage.lessons.length+usage.lostMakeups>=total?'Pacote encerrado':window.end<currentDate?(remaining?'Em reposição':'Vencido'):window.end===currentDate?'Vence hoje':'A vencer';
  const id=esc(student.id);
  return `<tr><td><strong>${esc(student.name)}</strong></td><td>${esc(student.responsible_professional_id?(professionals.get(student.responsible_professional_id)||'Profissional não listado'):'Sem profissional vinculado')}</td><td>Mensal · ${total/4}x por semana</td>
  <td>${student.plan_started_on?esc(student.plan_started_on.split('-').reverse().join('/')):'Não informado'}</td>
  <td>${esc(window.end.split('-').reverse().join('/'))}</td><td>${esc(suggestedRenewalStart(student).split('-').reverse().join('/'))}</td><td>${student.plan_renewed_on?esc(student.plan_renewed_on.split('-').reverse().join('/')):'Sem registro'}</td><td>${window.start>currentDate?'Ainda não iniciado':remaining+' de '+total}</td>
  <td>${status}</td>
  <td><button type="button" class="secondary" data-whatsapp-receipt="${id}">Enviar pelo WhatsApp</button>
  ${staff?.role!=='professional'?`<button type="button" class="secondary" data-edit-student="${id}">Editar</button> <button type="button" data-renew-monthly="${id}">Renovar pacote</button>${editPilatesRenewalButton(student)}`:''}</td></tr>`;
 }).join('')||'<tr><td colspan="10" class="empty">'+(month?'Nenhum pacote encontrado para os filtros selecionados.':'Selecione um mês para consultar os vencimentos.')+'</td></tr>';
}
function selectRenewalMonth(offset){
 const currentMonth=day(new Date()).slice(0,7);
 const [year,month]=currentMonth.split('-').map(Number);
 const date=new Date(Date.UTC(year,month-1+offset,1));
 $('renewalMonth').value=date.toISOString().slice(0,7);
 renderRenewals();
}
function showRenewals(show){
 $('classRenewals').classList.toggle('hidden',!show);
 $('classHistory').classList.toggle('hidden',show);
 $('classPlanFilter').classList.toggle('hidden',show);
 $('attendance').classList.toggle('hidden',show);
 for(const [id,active] of [['showClassHistory',!show],['showRenewals',show]]){
  $(id).setAttribute('aria-pressed',String(active));
  $(id).classList.toggle('secondary',!active);
 }
 if(show)renderRenewals();
}
$('renewalMonth').value=today.slice(0,7);
$('renewalMonth').onchange=renderRenewals;
$('renewalProfessional').onchange=renderRenewals;
$('renewalCurrentMonth').onclick=()=>selectRenewalMonth(0);
$('renewalNextMonth').onclick=()=>selectRenewalMonth(1);
$('showClassHistory').onclick=()=>showRenewals(false);
$('showRenewals').onclick=()=>showRenewals(true);

function halfwayPackage(student){
 const total=monthlyLessonLimit[student.pilates_plan];
 if(!total||isTestStudent(student))return null;
 const {lessons,remaining}=packageUsage(student);
 const used=lessons.length;
 return used>=total/2&&remaining>0?{used,total,remaining,lessons}:null;
}
function halfwayAttendanceDetails(lessons){
 const format=new Intl.DateTimeFormat('pt-BR',{
  timeZone:'America/Fortaleza',dateStyle:'short',timeStyle:'short'
 });
 return lessons.map(lesson=>{
  const source=lesson.source==='facial'?'Reconhecimento facial':
   lesson.source==='manual'?'Registro manual':'Origem não informada';
  return format.format(new Date(lesson.occurred_at))+' · '+source;
 });
}
let classSearchQuery='';
function renderClasses(){
 if(!$('classRenewals').classList.contains('hidden'))renderRenewals();
 const allowed=staff?.role==='professional'?new Set(data.appointments.filter(a=>a.professional_id===session?.user?.id).map(a=>a.student_id).concat(data.students.filter(s=>s.responsible_professional_id===session?.user?.id).map(s=>s.id))):null;
 const planFilter=$('classPlanFilter');
 const selectedPlan=planFilter.value;
 const eligible=data.students.filter(s=>(!allowed||allowed.has(s.id))&&s.active&&s.activity==='Pilates'&&
  (!selectedPlan||s.pilates_plan===selectedPlan)).sort((a,b)=>a.name.localeCompare(b.name,'pt-BR'));
 const canFilterProfessional=staff?.role==='admin'||staff?.role==='reception';
 const professionalFilter=$('classProfessionalFilter');
 const selectedProfessionalId=canFilterProfessional?professionalFilter.value:'';
 if(canFilterProfessional){
  const assigned=new Map();
  data.students.filter(s=>s.active&&s.activity==='Pilates'&&!isTestStudent(s)).forEach(s=>{if(s.responsible_professional_id)assigned.set(s.responsible_professional_id,(assigned.get(s.responsible_professional_id)||0)+1);});
  const professionals=data.professionals.filter(p=>p.user_id).sort((a,b)=>a.name.localeCompare(b.name,'pt-BR'));
  professionalFilter.innerHTML='<option value="">Todos os profissionais</option>'+professionals.map(p=>'<option value="'+esc(p.user_id)+'">'+esc(p.name)+' ('+(assigned.get(p.user_id)||0)+')</option>').join('')+(Array.from(assigned.keys()).some(id=>!professionals.some(p=>p.user_id===id))?'<option value="__unknown__">Profissional não listado</option>':'');
  professionalFilter.value=selectedProfessionalId&&Array.from(professionalFilter.options).some(o=>o.value===selectedProfessionalId)?selectedProfessionalId:'';
  const id=professionalFilter.value;
  const countable=eligible.filter(s=>!isTestStudent(s));
  const total=id?countable.filter(s=>id==='__unknown__'?s.responsible_professional_id&&!professionals.some(p=>p.user_id===s.responsible_professional_id):s.responsible_professional_id===id).length:countable.length;
  $('classProfessionalCount').textContent=total+' aluno(s) de Pilates '+(id?'com o profissional selecionado':'ativo(s)')+(selectedPlan?' · '+planFilter.selectedOptions[0].textContent:id?'':' no total');
 }
 const filteredByProfessional=canFilterProfessional&&professionalFilter.value?eligible.filter(s=>professionalFilter.value==='__unknown__'?s.responsible_professional_id&&!data.professionals.some(p=>p.user_id===s.responsible_professional_id):s.responsible_professional_id===professionalFilter.value):eligible;
 const renewals=filteredByProfessional.filter(student=>{
  const total=student.pilates_plan==='test_2'?2:monthlyLessonLimit[student.pilates_plan];
  if(!total)return false;
  if(student.pilates_plan==='test_2')return classAttendance(student).length>=total;
  const usage=packageUsage(student);
  return usage.lessons.length+usage.lostMakeups>=total;
 });
 const reminder=$('packageRenewalReminder');
 reminder.classList.toggle('hidden',!renewals.length);
 reminder.innerHTML=renewals.length?'<strong>Pacotes esgotados · renovação pendente</strong><ul>'+
  renewals.map(student=>'<li>'+esc(student.name)+' <button type="button" class="secondary" data-whatsapp-receipt="'+esc(student.id)+'">Enviar pelo WhatsApp</button></li>').join('')+'</ul>':'';
 const halfway=filteredByProfessional.flatMap(student=>{
  const progress=halfwayPackage(student);
  return progress?[{student,...progress}]:[];
 });
 const halfwayReminder=$('packageHalfwayReminder');
 halfwayReminder.classList.toggle('hidden',halfway.length===0);
 halfwayReminder.innerHTML=halfway.length?'<h3>Metade do pacote atingida</h3><ul class="halfway-reminder-list">'+
  halfway.map(({student,used,total,remaining,lessons})=>
   '<li><div class="halfway-reminder-header"><div><strong>'+esc(student.name)+'</strong><br><small>'+used+' de '+total+
   ' aulas realizadas · '+remaining+' disponível(is)</small></div>'+
   '<button type="button" class="secondary" data-whatsapp-halfway="'+esc(student.id)+'">Abrir mensagem no WhatsApp</button></div>'+
   '<details><summary>Conferir presenças ('+used+')</summary><ol>'+
   halfwayAttendanceDetails(lessons).map(detail=>'<li>'+esc(detail)+'</li>').join('')+'</ol></details></li>'
  ).join('')+'</ul>':'';

 const studentFilter=$('classStudentFilter');
 const previousSelection=studentFilter.value;
 const nameCounts=new Map();
 filteredByProfessional.forEach(s=>nameCounts.set(s.name,(nameCounts.get(s.name)||0)+1));
 studentFilter.innerHTML='<option value="">Todos os alunos</option>'+filteredByProfessional.map(s=>'<option value="'+esc(s.id)+'">'+esc(s.name)+(nameCounts.get(s.name)>1?' — '+(s.plan_started_on||'sem início')+' / '+(s.plan_expires_on||'sem vencimento'):'')+'</option>').join('');
 studentFilter.value=filteredByProfessional.some(s=>s.id===previousSelection)?previousSelection:'';
 const selectedStudentId=studentFilter.value;
 const search=$('classSearch');
 if(search.value!==classSearchQuery)search.value=classSearchQuery;
 const query=classSearchQuery.trim().toLocaleLowerCase('pt-BR');
 const rows=filteredByProfessional.filter(s=>(!selectedStudentId||s.id===selectedStudentId)&&s.name.toLocaleLowerCase('pt-BR').includes(query));
 $('classRows').innerHTML=rows.map(s=>{
 if(s.pilates_plan==='daily')return '<article class="card"><h3>'+esc(s.name)+'</h3>'+
  '<p>Diária · pagamento lançado manualmente no Financeiro</p>'+
  '<button class="secondary" data-print-classes="'+esc(s.id)+'">Histórico completo (A4)</button></article>';
 const appointments=classAppointments(s), attendance=classAttendance(s);
 const weeklyLimit={monthly_1:1,monthly_2:2,monthly_3:3}[s.pilates_plan];
 const today=day(new Date());
 const todayUTC=new Date(today+'T12:00:00Z');
 const mondayUTC=new Date(todayUTC);
 mondayUTC.setUTCDate(todayUTC.getUTCDate()-((todayUTC.getUTCDay()+6)%7));
 const monday=mondayUTC.toISOString().slice(0,10);
 const window=packageWindow(s);
 const usage=weeklyLimit?packageUsage(s):null;
 const inMakeupWeek=window&&today>window.end&&today<=addCalendarDays(window.end,7);
 const outsideValidity=weeklyLimit&&(window?today<window.start||today>addCalendarDays(window.end,7):true);
 const validityLabel=!window?'vigência não informada':today<window.start?'pacote ainda não iniciado':'pacote vencido';
 const weeklyDates=new Set((usage?.lessons??attendance).map(t=>day(t.occurred_at))
  .filter(date=>date>=monday&&date<=today));
 const used=s.pilates_plan==='test_2'?attendance.length:weeklyLimit?usage.lessons.length:appointments.filter(a=>attendance.some(t=>t.appointment_id===a.id)).length;
 const total=s.pilates_plan==='test_2'?2:monthlyLessonLimit[s.pilates_plan]||appointments.length;
 const history=classAttendance(s,false);
 const afterExpiry=window?history.filter(t=>day(t.occurred_at)>window.end&&!usage.makeups.includes(t)):[];
 const afterExpiryDates=[...new Set(afterExpiry.map(t=>day(t.occurred_at)))].sort()
  .map(date=>date.split('-').reverse().join('/'));
 const historySummary='<p><strong>Presenças no histórico completo:</strong> '+history.length+'</p>'+
  (window?'<p>Prazo de reposição até '+esc(addCalendarDays(window.end,7).split('-').reverse().join('/'))+' · '+usage.makeups.length+' usada(s) após o vencimento.</p>':'')+
  (afterExpiry.length?'<p><strong>Presenças fora do saldo ou prazo do pacote:</strong> '+afterExpiry.length+
   ' ('+esc(afterExpiryDates.join(', '))+'). Confira a vigência do pacote.</p>':'');
 // Faltas manuais sao armazenadas em pilates_class_adjustments, nao apenas em weekly_absences.
 // Nao desconta falta de presenca nem duplica um dia que ja tenha comparecimento.
 const reconciled=absenceReconciliation(s,window,attendance);
 const lostMakeups=usage?.lostMakeups||0;
 const remainingLessons=Math.max(0,total-used-lostMakeups);
 const confirmedAbsences=Math.min(remainingLessons,Math.max(0,reconciled.total-lostMakeups));
 const cycleAdjustments=(data.pilates_class_adjustments||[]).filter(a=>a.student_id===s.id&&(!window||a.class_date>=window.start&&a.class_date<=(a.status==='makeup_missed'?addCalendarDays(window.end,7):window.end)));
 const makeupLimit={monthly_1:1,monthly_2:2,monthly_3:3}[s.pilates_plan]||0;
 const makeupUsed=cycleAdjustments.filter(a=>a.status==='made_up').length;
 const allAbsences=cycleAdjustments.filter(a=>['absent','excused','made_up'].includes(a.status)).length;
 const lostAbsences=Math.max(0,allAbsences-makeupLimit);
 const pendingMakeups=Math.min(remainingLessons,Math.max(0,Math.min(reconciled.total+lostMakeups,makeupLimit)-makeupUsed-lostMakeups));
 const exhausted=used+lostMakeups>=total&&total>0;
 const testExhausted=used>=total&&total>0;
 const visiblePresences=Math.min(used,total);
 const dotLost=i=>i>=visiblePresences&&i<visiblePresences+lostMakeups;
 const dotBlocked=i=>outsideValidity||(inMakeupWeek&&i>=visiblePresences+lostMakeups+usage.remaining);
 const dots=Array.from({length:total},(_,i)=>'<span aria-label="Aula '+(i+1)+': '+(testExhausted?'pacote esgotado':i<visiblePresences?'presença confirmada':dotLost(i)?'falta na reposição · aula perdida':i<visiblePresences+lostMakeups+confirmedAbsences?'falta confirmada':dotBlocked(i)?'indisponível · saldo ou prazo de reposição':'disponível')+'" style="display:inline-flex;align-items:center;justify-content:center;width:30px;height:30px;border-radius:50%;background:'+(testExhausted||dotLost(i)?'#b42318':i<visiblePresences?'#237b50':i<visiblePresences+lostMakeups+confirmedAbsences?'#eab308':dotBlocked(i)?'#66746e':'#e0e5e3')+';color:'+(i<visiblePresences||testExhausted||dotLost(i)||(dotBlocked(i)&&i>=visiblePresences+lostMakeups+confirmedAbsences)?'white':'#344840')+'">'+(i+1)+'</span>').join('');
 return '<article class="card" style="margin-bottom:20px"><div class="toolbar"><h3>'+esc(s.name)+'</h3>'+(staff?.role!=='professional'?'<button class="secondary" data-edit-student="'+s.id+'">Editar professor responsável</button>':'')+(staff?.role==='admin'||(staff?.role==='professional'&&s.responsible_professional_id===staff.user_id)?'<button type="button" class="secondary" data-training-student="'+s.id+'">Ficha técnica de treino</button>':'')+'<button class="secondary" data-print-classes="'+s.id+'">Histórico completo (A4)</button><button class="secondary" data-print-receipt="'+s.id+'">Imprimir comprovante</button><button type="button" class="secondary" data-whatsapp-receipt="'+s.id+'">Enviar pelo WhatsApp</button>'+(staff?.role!=='professional'&&s.pilates_plan?.startsWith('monthly_')?'<button data-renew-monthly="'+s.id+'">Renovar pacote</button>'+editPilatesRenewalButton(s):'')+(staff?.role!=='professional'&&s.pilates_plan==='test_2'?'<button data-renew-classes="'+s.id+'">Renovar pacote de teste</button>':'')+'</div><p>Professor responsável: '+esc(data.professionals.find(p=>p.user_id===s.responsible_professional_id)?.name||'Não vinculado')+'</p>'+'<p>'+(s.pilates_plan==='test_2'?'Pacote de teste · 2 aulas · horário livre · intervalo mínimo de 30 minutos' :'Pacote mensal · '+total+' aulas · '+weeklyLimit+'x por semana'+(window?' · '+window.start+' a '+window.end :' · defina início do pacote em Editar aluno'))+'</p>'+(weeklyLimit?renewalDates(s):'')+'<div style="display:flex;gap:8px;flex-wrap:wrap;margin:10px 0"><button type="button" class="secondary" data-daily-absence="'+s.id+'">Registrar falta</button><button type="button" class="secondary" data-manual-history="'+s.id+'">Registrar presença manual</button></div>'+'<p><strong>Reposições do pacote:</strong> '+(exhausted?'Pacote concluído · nenhuma reposição pendente':outsideValidity?'Reposições indisponíveis · '+validityLabel:inMakeupWeek?usage.remaining+' disponível(is) na semana de reposição':makeupUsed+' de '+makeupLimit+' utilizadas · '+pendingMakeups+' pendente(s) · '+lostAbsences+' falta(s) sem direito a reposição'+(lostMakeups?' · '+lostMakeups+' reposição(ões) perdida(s)':''))+'</p>'+'<p>Dias habituais: '+esc(weekdayLabel(s.weekly_class_days))+' <button class="secondary" data-edit-weekdays="'+s.id+'">Editar dias</button></p><div style="display:flex;gap:8px;flex-wrap:wrap" role="group" aria-label="Progresso das aulas">'+dots+'</div><p style="font-weight:600;color:'+(exhausted?'#b42318':'#174c39')+'">'+(exhausted?(lostMakeups?'Pacote encerrado · '+used+' presença(s) e '+lostMakeups+' reposição(ões) perdida(s)':'Pacote esgotado — todas as aulas realizadas'):used+' de '+total+' aulas realizadas no pacote'+(confirmedAbsences?' · '+confirmedAbsences+' falta(s) confirmada(s)':'')+(outsideValidity?' · 0 aulas disponíveis ('+validityLabel+')':inMakeupWeek?' · '+usage.remaining+' disponível(is) para reposição':weeklyLimit?' · '+weeklyDates.size+' nesta semana':''))+'</p>'+historySummary+'<table><thead><tr><th>Aula</th><th>Professor vinculado</th><th>Presença</th><th>Ação</th></tr></thead><tbody>'+appointments.map(a=>{const t=attendance.find(t=>t.appointment_id===a.id);return '<tr><td>'+esc(new Date(a.starts_at).toLocaleString('pt-BR',{timeZone:'America/Fortaleza'}))+'</td><td>'+esc(t?.taught_by_professional_id?data.professionals.find(p=>p.user_id===t.taught_by_professional_id)?.name:teacher(a))+'</td><td>'+(t?esc(new Date(t.occurred_at).toLocaleString('pt-BR',{timeZone:'America/Fortaleza'}))+' · '+(t.source==='facial'?'Facial':'Manual'):'Pendente')+'</td><td>'+(!t&&a.status==='scheduled'&&!exhausted&&(s.pilates_plan==='test_2'||new Date(a.starts_at)<=new Date())?'<button data-present="'+a.id+'">Marcar presença manual</button>':t&&staff?.role==='admin'?'<button class="secondary" data-edit-class-teacher="'+t.id+'">Editar professor</button> <button class="secondary" data-void-attendance="'+t.id+'">Anular presença</button>':'—')+'</td></tr>';}).join('')+attendance.filter(t=>!t.appointment_id).map(t=>'<tr><td>Aula em horário livre</td><td>'+esc(data.professionals.find(p=>p.user_id===t.taught_by_professional_id)?.name||'Professor não informado')+'</td><td>'+esc(new Date(t.occurred_at).toLocaleString('pt-BR',{timeZone:'America/Fortaleza'}))+' · '+(t.source==='facial'?'Facial':'Manual')+'</td><td>'+(staff?.role==='admin'?'<button class="secondary" data-edit-class-teacher="'+t.id+'">Editar professor</button> <button class="secondary" data-void-attendance="'+t.id+'">Anular presença</button>':'—')+'</td></tr>').join('')+cycleAdjustments.filter(a=>['absent','excused','made_up','makeup_missed'].includes(a.status)).filter(a=>!attendance.some(t=>day(t.occurred_at)===a.class_date)).map(a=>'<tr style="background:#fff7e8"><td>'+esc(a.class_date.split('-').reverse().join('/'))+'</td><td>—</td><td>'+esc(({absent:'Falta confirmada',excused:'Falta justificada',made_up:'Aula reposta',makeup_missed:'Falta na reposição · aula perdida'})[a.status]||a.status)+(a.note?' · '+esc(a.note):'')+'</td><td><button type="button" class="secondary" data-edit-daily-absence="'+s.id+'" data-absence-date="'+esc(a.class_date)+'">Editar falta</button></td></tr>').join('')+ (data.pilates_weekly_absences||[]).filter(w=>w.student_id===s.id&&w.missing_classes>0&&(!window||w.week_start<=window.end&&w.week_end>=window.start)).map(w=>'<tr style="background:#fff7e8"><td>Semana '+esc(w.week_start.split('-').reverse().join('/'))+' a '+esc(w.week_end.split('-').reverse().join('/'))+'</td><td>—</td><td>'+(w.status==='excused'?'Falta desconsiderada':esc(w.missing_classes)+' falta(s) sem dia informado · '+esc(({reviewed:'Conferida',pending_review:'Aguardando conferência'})[w.status]||w.status))+(w.notes?' · '+esc(w.notes):'')+'</td><td><button type="button" class="secondary" data-absence-action="excused" data-absence-student="'+esc(s.id)+'" data-absence-week="'+esc(w.week_start)+'">Justificar / editar motivo</button>'+(w.status==='excused'?' <button type="button" class="secondary" data-absence-action="reviewed" data-absence-student="'+esc(s.id)+'" data-absence-week="'+esc(w.week_start)+'">Voltar a contar falta</button>':'')+'</td></tr>').join('')+'</tbody></table>'+(data.attendance_voids||[]).filter(v=>v.student_id===s.id).map(v=>{const t=data.attendance.find(a=>a.id===v.attendance_id);return '<p><small>Presença anulada (não consome aula): '+esc(t?new Date(t.occurred_at).toLocaleString('pt-BR',{timeZone:'America/Fortaleza'}):v.attendance_id)+' · Motivo: '+esc(v.reason)+'</small></p>';}).join('')+(!appointments.length&&!attendance.length?'<p>Nenhuma presença ou aula agendada.</p>':'')+'</article>';
 }).join('')||(eligible.length||selectedPlan
  ?'<p>Nenhum aluno de Pilates corresponde aos filtros selecionados.</p>'
  :'<p>Nenhum aluno de Pilates disponível.</p>');
}
document.addEventListener('click',async e=>{
 const button=e.target.closest('[data-void-attendance]');if(!button||button.disabled)return;
 if(staff?.role!=='admin')return notify('Somente administradores podem anular presenças.');
 const a=data.attendance.find(t=>t.id===button.dataset.voidAttendance);
 if(!a||(data.attendance_voids||[]).some(v=>v.attendance_id===a.id))return notify('Presença não encontrada ou já anulada.');
 const student=data.students.find(s=>s.id===a.student_id);
 const when=new Date(a.occurred_at).toLocaleString('pt-BR',{timeZone:'America/Fortaleza'});
 const reason=prompt('Motivo da anulação de '+(student?.name||'aluno')+' em '+when+' (entre 10 e 500 caracteres).\n\nAo clicar em OK, a presença será anulada e a aula voltará ao saldo, se ainda estiver na vigência. O registro facial ficará no histórico.');
 if(reason===null)return;
 if(reason.trim().length<10||reason.trim().length>500)return notify('Informe um motivo entre 10 e 500 caracteres.');
 button.disabled=true;
 try{
  await api('/rest/v1/attendance_voids',{method:'POST',body:JSON.stringify({attendance_id:a.id,student_id:a.student_id,reason:reason.trim(),voided_by:staff.user_id})});
  await reload();notify('Presença anulada com auditoria. O reconhecimento facial foi preservado.');
 }catch(error){notify('Não foi possível anular: '+(error.message||error));button.disabled=false;}
});
const teacherDialog=document.getElementById('teacherClassDialog')||document.createElement('dialog');
teacherDialog.id='teacherClassDialog';
teacherDialog.style.cssText='width:min(460px,94vw);border:0;border-radius:14px;padding:26px;box-shadow:0 18px 55px #0003';
teacherDialog.innerHTML='<h3 style="margin:0 0 12px">Professor que ministrou a aula</h3><p id="teacherClassSummary" style="margin-bottom:16px"></p><form id="teacherClassForm" style="display:flex;flex-direction:column;gap:14px"><strong>Selecione o profissional</strong><div id="teacherClassOptions" role="radiogroup" aria-label="Profissionais ativos" style="display:flex;flex-direction:column;gap:8px"></div><div style="display:flex;gap:10px;justify-content:flex-end"><button type="button" class="secondary" id="teacherClassCancel">Cancelar</button><button type="submit" id="teacherClassSave">Salvar professor</button></div></form>';
if(!teacherDialog.isConnected)document.body.append(teacherDialog);
$('teacherClassCancel').onclick=()=>teacherDialog.close();
let editingTeacherAttendanceId=null;
document.addEventListener('click',async e=>{
 const button=e.target.closest('[data-edit-class-teacher]');if(!button)return;
 if(staff?.role!=='admin')return notify('Acesso restrito.');
 const attendance=data.attendance.find(a=>a.id===button.dataset.editClassTeacher);
 if(!attendance)return notify('Aula não encontrada.');
 let professionals;
 try{
  professionals=(await allRows('professionals')).filter(p=>p.active);
  data.professionals=professionals;
 }catch(error){return notify('Não foi possível carregar profissionais: '+error.message);}
 if(!professionals.length)return notify('Nenhum profissional ativo disponível para sua conta. Verifique as permissões.');
 editingTeacherAttendanceId=attendance.id;
 const student=data.students.find(s=>s.id===attendance.student_id);
 $('teacherClassSummary').textContent=(student?.name||'Aluno')+' · '+new Date(attendance.occurred_at).toLocaleString('pt-BR',{timeZone:'America/Fortaleza'});
 const options=$('teacherClassOptions');
 options.replaceChildren();
 professionals.forEach((p,i)=>{
  const label=document.createElement('label');
  label.style.cssText='display:flex;align-items:center;gap:12px;padding:12px;border:1px solid #d6e0d9;border-radius:9px;cursor:pointer;color:#243c35;background:#fff';
  const radio=document.createElement('input');
  radio.type='radio';radio.name='teacherForClass';radio.value=p.user_id;radio.required=true;
  radio.style.cssText='width:18px;height:18px;flex:0 0 auto;margin:0';
  radio.checked=attendance.taught_by_professional_id===p.user_id;
  const text=document.createElement('span');text.textContent=p.name;
  label.append(radio,text);options.append(label);
 });
 // Avoid stacked dialogs if a prior editor was left open.
 document.querySelectorAll('dialog[open]').forEach(d=>{if(d!==teacherDialog)d.close();});
 if(!teacherDialog.open)teacherDialog.showModal();
});
$('teacherClassForm').onsubmit=async e=>{
 e.preventDefault();
 if(staff?.role!=='admin'||!editingTeacherAttendanceId)return notify('Acesso restrito.');
 const selectedId=teacherDialog.querySelector('input[name="teacherForClass"]:checked')?.value;
 const chosen=data.professionals.find(p=>p.user_id===selectedId&&p.active);
 if(!chosen)return notify('Selecione um profissional cadastrado.');
 const save=$('teacherClassSave');save.disabled=true;
 try{
  await api('/rest/v1/rpc/assign_attendance_teacher',{method:'POST',body:JSON.stringify({p_attendance_id:editingTeacherAttendanceId,p_professional_id:chosen.user_id})});
  teacherDialog.close();editingTeacherAttendanceId=null;
  await reload();notify('Professor da aula atualizado.');
 }catch(error){notify(error.message);}finally{save.disabled=false;}
};
$('classSearch').oninput=event=>{
 classSearchQuery=event.currentTarget.value;
 renderClasses();
};
window.addEventListener('pageshow',()=>{
 if(!$('classes').classList.contains('hidden'))renderClasses();
});
$('classStudentFilter').onchange=renderClasses;
$('classProfessionalFilter').onchange=renderClasses;
$('classPlanFilter').onchange=renderClasses;
function filterFisioterapia(enabled){
 const button=$('patientsOnly');
 button.setAttribute('aria-pressed',String(enabled));
 button.textContent=enabled?'Mostrar todos':'Somente fisioterapia';
 $('pilatesRoster').classList.toggle('hidden',enabled);
}
$('patientsOnly').onclick=()=>filterFisioterapia($('patientsOnly').getAttribute('aria-pressed')!=='true');
$('classPatients').onclick=()=>{
 filterFisioterapia(true);
 $('search').value='';
 $('studentCodeSearch').value='';
 document.querySelector('[data-view="students"]').click();
 render();
};
$('classClearFilter').onclick=()=>{
 classSearchQuery='';
 for(const id of ['classStudentFilter','classProfessionalFilter','classPlanFilter'])$(id).value='';
 renderClasses();
};
function whatsappPhone(value){
 const digits=String(value||'').replace(/\D/g,'');
 const phone=digits.length===10||digits.length===11?'55'+digits:digits;
 return /^55\d{10,11}$/.test(phone)?phone:'';
}

function openWhatsapp(url){
 const whatsappTab=window.open(url,'vitale_whatsapp');
 if(!whatsappTab)return notify('O navegador bloqueou a aba do WhatsApp. Permita pop-ups para o sistema Vitale e tente novamente.');
 whatsappTab.focus();
}

function openWhatsappMessage(phone,message){
 const query=new URLSearchParams({phone,text:message});
 openWhatsapp('https://web.whatsapp.com/send?'+query);
}

$('connectWhatsapp').onclick=()=>{
 if(staff?.role==='admin')openWhatsapp('https://web.whatsapp.com/');
};

$('whatsappTestForm').onsubmit=event=>{
 event.preventDefault();
 if(staff?.role!=='admin')return;
 const form=event.currentTarget;
 const phone=whatsappPhone(form.elements.phone.value);
 if(!phone)return notify('Informe um telefone brasileiro válido com DDD.');
 openWhatsappMessage(phone,form.querySelector('textarea').value);
};

document.addEventListener('click',e=>{
 const button=e.target.closest('[data-whatsapp-halfway]');
 if(!button)return;
 const student=data.students.find(s=>s.id===button.dataset.whatsappHalfway&&s.active);
 const progress=student&&halfwayPackage(student);
 if(!progress)return notify('O saldo mudou. Atualize a lista do pacote.');
 const phone=whatsappPhone(student.phone);
 if(!phone)return notify('Cadastre um telefone válido com DDD em Alunos e pacientes.');
 const firstName=student.name.trim().split(/\s+/)[0];
 const {used,total,remaining,lessons}=progress;
 const period=packageWindow(student);
 const formatDate=date=>date.split('-').reverse().join('/');
 const dates=halfwayAttendanceDetails(lessons).map((detail,index)=>(index+1)+'. '+detail);
 openWhatsappMessage(phone,[
  '*Vitale Fisioterapia e Pilates*',
  'Olá, '+firstName+'! Você já atingiu a metade do seu pacote de Pilates.',
  '*Vigência do pacote:* '+formatDate(period.start)+' a '+formatDate(period.end)+'\n'+
   '*Aulas realizadas:* '+used+' de '+total+'\n'+
   '*Saldo disponível hoje:* '+remaining+(remaining===1?' aula':' aulas'),
  '*Presenças registradas no pacote*\n'+dates.join('\n'),
  'Se tiver dúvidas sobre algum registro, fale com a gente. Até a próxima aula!'
 ].join('\n\n'));
});
document.addEventListener('click',e=>{
 const b=e.target.closest('[data-whatsapp-receipt]');if(!b)return;
 const student=data.students.find(s=>s.id===b.dataset.whatsappReceipt);if(!student)return;
 const phone=whatsappPhone(student.phone);
 if(!phone){window.alert('Este aluno nao possui um telefone valido com DDD. Abra Alunos e pacientes, edite o telefone e tente novamente. Nenhuma mensagem foi enviada.');return;}
 const period=packageWindow(student);
 const inPeriod=d=>!period||(d>=period.start&&d<=period.end);
 const lessons=(student.pilates_plan==='test_2'?classAttendance(student):packageAttendances(student)).slice().sort((a,b)=>a.occurred_at.localeCompare(b.occurred_at));
 const total=student.pilates_plan==='test_2'?2:monthlyLessonLimit[student.pilates_plan]||0;
 const used=lessons.length;
 const adjustments=(data.pilates_class_adjustments||[]).filter(a=>a.student_id===student.id&&inPeriod(a.class_date));
 const {individual,undated,total:absentCount,confirmedWithoutDate}=absenceReconciliation(student,period,classAttendance(student));
 const absenceDates=[...new Set(individual.map(a=>a.class_date))].sort();
 const limit={monthly_1:1,monthly_2:2,monthly_3:3}[student.pilates_plan]||0;
 const madeUp=adjustments.filter(a=>a.status==='made_up').length;
 const format=d=>d.split('-').reverse().join('/');
 const plan={monthly_1:'Mensal - 1x por semana',monthly_2:'Mensal - 2x por semana',monthly_3:'Mensal - 3x por semana',test_2:'Teste - 2 aulas',daily:'Diária'}[student.pilates_plan]||'Nao informado';
 const presenceDates=[...new Set(lessons.map(t=>day(t.occurred_at)))].sort();
 const availableMakeups=Math.min(Math.max(0,total-used),Math.max(0,Math.min(absentCount,limit)-madeUp));
 const lines=[
  '🌿 *VITALE | Fisioterapia & Pilates*',
  '📋 *RELATÓRIO DE AULAS*',
  '',
  '👤 *Aluno:* '+student.name,
  '📅 *Plano:* '+plan,
  period?'🗓️ *Vigência:* '+format(period.start)+' a '+format(period.end):'🗓️ *Pacote de teste*',
  '',
  '*PRESENÇAS*',
  '✅ Realizadas: '+used+' de '+total,
  '📚 Disponíveis: '+(period?packageUsage(student).remaining:Math.max(0,total-used)),
  '📆 Datas: '+(presenceDates.length?presenceDates.map(format).join(', '):'Nenhuma'),
  '',
  '*FALTAS*',
  '❌ Total: '+absentCount,
  '📆 Datas: '+(absenceDates.length?absenceDates.map(format).join(', '):absentCount?'Sem datas individuais registradas':'Nenhuma'),
  ...(undated?['ℹ️ '+(undated===1?'1 falta sem data individual:':undated+' faltas sem data individual:'),
   ...confirmedWithoutDate.map(week=>'• '+format(week.week_start)+' a '+format(week.week_end)+
    ' · '+week.missing_classes+(week.missing_classes===1?' falta':' faltas'))]:[]),
  '',
  '*REPOSIÇÕES*',
  '🔄 Limite permitido: '+limit,
  '🔄 Registradas: '+madeUp,
  '🔄 Disponíveis: '+(period&&day(new Date())>period.end?packageUsage(student).remaining:availableMakeups),
  '',
  '💚 Obrigado por fazer parte da Vitale!',
  ...(total>0&&used>=total?['','','Todas as aulas do seu pacote foram realizadas. Aguardamos você na próxima aula!']:[])
 ];
 openWhatsappMessage(phone,lines.join('\n'));
});
document.addEventListener('click',e=>{
 const b=e.target.closest('[data-print-receipt]');if(!b)return;
 const s=data.students.find(s=>s.id===b.dataset.printReceipt);if(!s)return;
 const appointments=classAppointments(s), attendance=classAttendance(s);
 const receiptToday=day(new Date()), receiptUTC=new Date(receiptToday+'T12:00:00Z');
 receiptUTC.setUTCDate(receiptUTC.getUTCDate()-((receiptUTC.getUTCDay()+6)%7));
 const receiptMonday=receiptUTC.toISOString().slice(0,10);
 const weeklyLimit={monthly_1:1,monthly_2:2,monthly_3:3}[s.pilates_plan];
 const rows=(s.pilates_plan==='test_2'?attendance:monthlyLessonLimit[s.pilates_plan]?packageAttendances(s):attendance).slice().sort((a,b)=>a.occurred_at.localeCompare(b.occurred_at));
 const total=s.pilates_plan==='test_2'?2:monthlyLessonLimit[s.pilates_plan]||appointments.length;
 const used=s.pilates_plan==='test_2'?rows.length:new Set(rows.map(t=>day(t.occurred_at))).size;
 const plans={monthly_1:'Mensal - 1x por semana',monthly_2:'Mensal - 2x por semana',monthly_3:'Mensal - 3x por semana',test_2:'Teste - 2 aulas',daily:'Diária'};

 // Faltas e reposicoes sao apuradas apenas dentro da vigencia do pacote atual.
 const receiptWindow=packageWindow(s);
 const inReceiptPackage=d=>!receiptWindow||(d>=receiptWindow.start&&d<=receiptWindow.end);
 const adjustments=(data.pilates_class_adjustments||[]).filter(a=>a.student_id===s.id&&inReceiptPackage(a.class_date));
 const absenceDates=[...new Set(adjustments.filter(a=>a.status==='absent'||a.status==='excused'||a.status==='made_up').map(a=>a.class_date))].filter(d=>!rows.some(t=>day(t.occurred_at)===d)).sort();
 const weeklyAbsences=(data.pilates_weekly_absences||[]).filter(w=>w.student_id===s.id&&w.status==='reviewed'&&(!receiptWindow||(w.week_start<=receiptWindow.end&&w.week_end>=receiptWindow.start))).reduce((n,w)=>n+w.missing_classes,0);
 // Resumos semanais nao identificam datas individuais; nunca inventar uma data.
 const absenceCount=Math.max(absenceDates.length,weeklyAbsences);
 const undatedAbsences=Math.max(0,absenceCount-absenceDates.length);
 const makeupLimit={monthly_1:1,monthly_2:2,monthly_3:3}[s.pilates_plan]||0;
 const madeUpCount=adjustments.filter(a=>a.status==='made_up').length;
 const eligibleMakeups=Math.min(absenceCount,makeupLimit);
 const makeupsRemaining=Math.max(0,eligibleMakeups-madeUpCount);
 const formatAbsenceDate=d=>d.split('-').reverse().join('/');
 const absenceSection='<hr><h2>Faltas e reposicoes</h2><p><strong>Faltas registradas: '+absenceCount+'</strong></p>'+
  (absenceDates.length?'<p>Datas das faltas:<br>'+absenceDates.map(d=>esc(formatAbsenceDate(d))).join('<br>')+'</p>':'')+
  (undatedAbsences?'<p>'+undatedAbsences+' falta(s) confirmada(s) em resumo semanal, sem dia individual informado.</p>':'')+
  (!absenceCount?'<p>Nenhuma falta registrada neste pacote.</p>':'')+
  '<p>Limite de reposicoes do plano: '+makeupLimit+'<br>Faltas com direito a reposicao: '+eligibleMakeups+
  '<br>Reposicoes registradas: '+madeUpCount+'<br><strong>Reposicoes ainda disponiveis: '+makeupsRemaining+'</strong></p>';
 const date=t=>new Date(t).toLocaleString('pt-BR',{timeZone:'America/Fortaleza',dateStyle:'short',timeStyle:'short'});
 const popup=window.open('','_blank');if(!popup)return notify('Permita abrir a janela de impressão.');
 const thermalText=value=>String(value).normalize('NFD').replace(/[\u0300-\u036f]/g,'');
 const content='<h1>VITALE</h1><p class="center">Fisioterapia e Pilates<br>Comprovante de aulas</p><p class="note">Emitido em '+esc(date(new Date()))+'</p><hr><p><strong>Aluno:</strong> '+esc(s.name)+'<br><strong>Plano:</strong> '+esc(plans[s.pilates_plan]||'Não informado')+'</p><p>'+ (s.pilates_plan==='test_2'?'Pacote atual'+(s.test_plan_started_at?' desde '+esc(date(s.test_plan_started_at)):'') :'Pacote de '+esc(packageWindow(s)?.start||'data nao definida')+' a '+esc(packageWindow(s)?.end||'data nao definida'))+'</p><hr><h2>Aulas realizadas</h2>'+ (rows.length?rows.map((t,i)=>'<div class="lesson"><strong>'+ (i+1)+'. '+esc(date(t.occurred_at))+'</strong><br>Professor: '+esc((data.professionals.find(p=>p.user_id===t.taught_by_professional_id)?.name||teacher(data.appointments.find(a=>a.id===t.appointment_id))).replace('Professor não informado','Nao informado'))+'</div>').join(''):'<p>Nenhuma aula registrada.</p>')+absenceSection+'<hr><p>Total '+(s.pilates_plan==='test_2'?'do pacote':'do pacote')+': '+total+'<br>Aulas utilizadas: '+used+'<br><strong>Aulas restantes: '+Math.max(0,total-used)+'</strong></p>'+(s.pilates_plan!=='test_2'?'<p class="note">Saldo referente ao plano semanal e às presenças registradas.</p>':'')+'<hr><p class="note">Professor vinculado à presença ou ao agendamento. Presença não comprova atendimento concluído.</p>';
 popup.document.write('<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><title>Comprovante Vitale</title><style id="receiptPageStyle">@page{size:57mm 200mm;margin:0}</style><style>*{box-sizing:border-box}html,body{margin:0!important;padding:0!important;width:57mm!important;min-height:0!important;background:#fff!important}body{padding:2mm 2mm 3mm!important;font:11px/1.3 Arial,sans-serif;color:#000;overflow-wrap:anywhere}h1{font-size:17px;text-align:center;margin:0 0 2mm;line-height:1.15;break-after:avoid}h2{font-size:12px;margin:5px 0}p{margin:5px 0}.center{text-align:center}.lesson{margin:5px 0;break-inside:avoid}hr{border:0;border-top:1px dashed #000;margin:6px 0}.note{font-size:9px}@media print{html,body{width:57mm!important}}</style></head><body>'+thermalText(content)+'</body></html>');
 popup.document.close();popup.focus();
 // Ajusta o comprimento do papel ao conteúdo para evitar paginação em 2/2.
 setTimeout(async()=>{try{await popup.document.fonts.ready;}catch{}const body=popup.document.body;const px=Math.max(body.scrollHeight,body.getBoundingClientRect().height);const mm=Math.ceil(px*25.4/96)+8;const style=popup.document.getElementById('receiptPageStyle');style.textContent='@page{size:57mm '+Math.max(60,mm)+'mm;margin:0}';popup.document.title='';popup.requestAnimationFrame(()=>popup.requestAnimationFrame(()=>popup.print()));},500);
});
document.addEventListener('click',e=>{
 const b=e.target.closest('[data-print-classes]');if(!b)return;
 const s=data.students.find(s=>s.id===b.dataset.printClasses);if(!s)return;
 const presences=classAttendance(s,false).map(t=>({date:day(t.occurred_at),time:new Date(t.occurred_at).toLocaleTimeString('pt-BR',{timeZone:'America/Fortaleza',hour:'2-digit',minute:'2-digit'}),kind:'presence',source:t.source,professor:(data.professionals.find(p=>p.user_id===t.taught_by_professional_id)?.name||data.professionals.find(p=>p.user_id===data.appointments.find(a=>a.id===t.appointment_id)?.professional_id)?.name||(data.professionals.find(p=>p.user_id===s.responsible_professional_id)?.name||'Não informado')+' (responsável; aula não atribuída)')}));
 const adjustments=(data.pilates_class_adjustments||[]).filter(a=>a.student_id===s.id).map(a=>({date:a.class_date,kind:'absence',status:a.status,note:a.note,makeup_date:a.makeup_date}));
 const presenceDays=new Set(presences.map(t=>t.date));
 const rows=[...presences,...adjustments.filter(a=>!presenceDays.has(a.date))].sort((a,b)=>a.date.localeCompare(b.date)||(a.kind==='presence'?-1:1));
 const absences=rows.filter(r=>r.kind==='absence'),madeUp=absences.filter(r=>r.status==='made_up').length;
 const weekly=(data.pilates_weekly_absences||[]).filter(w=>w.student_id===s.id&&w.missing_classes>0).sort((a,b)=>a.week_start.localeCompare(b.week_start));
 const reconciled=absenceReconciliation(s,null,presences.map(p=>({occurred_at:p.date+'T12:00:00Z'})));
 const weeklyConfirmed=reconciled.undated;
 const weeklyPending=weekly.filter(w=>w.status!=='reviewed'&&w.status!=='excused').reduce((sum,w)=>sum+w.missing_classes,0);
 const weeklyStatus={reviewed:'Conferida',excused:'Justificada',pending_review:'Aguardando conferência'};
 const printedWeeks=weekly.filter(w=>w.status!=='reviewed').concat(reconciled.confirmedWithoutDate);
 const unifiedRows=[...rows,...printedWeeks.map(w=>({date:w.week_start,kind:'weekly',week:w}))].sort((a,b)=>a.date.localeCompare(b.date)||(a.kind==='presence'?-1:1));
 const limit={monthly_1:1,monthly_2:2,monthly_3:3}[s.pilates_plan]||0;
 const popup=window.open('','_blank');if(!popup)return notify('Permita abrir a janela de impressão.');
 const statusLabel={absent:'Falta confirmada',excused:'Falta justificada',made_up:'Falta reposta',makeup_missed:'Falta na reposição · aula perdida'};
 popup.document.write('<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><title>Histórico completo — '+esc(s.name)+'</title><style>@page{size:A4;margin:12mm}body{font:13px Arial;margin:0;color:#16372c}h1{font-size:21px}table{border-collapse:collapse;width:100%}th,td{border:1px solid #bbb;padding:8px;text-align:left;vertical-align:top}th{background:#eef4f0}.absence{background:#fff7e8}.summary{padding:12px;background:#f3f7f4;margin:14px 0}small{color:#555}</style></head><body><h1>Vitale · Histórico completo de aulas</h1><h2>'+esc(s.name)+' · '+esc(s.student_code||'')+'</h2><p>Presenças e faltas registradas no sistema. A presença não comprova atendimento concluído.</p><div class="summary"><strong>Presenças:</strong> '+presences.length+' · <strong>Faltas com data individual:</strong> '+absences.length+' · <strong>Faltas semanais conferidas sem data:</strong> '+weeklyConfirmed+' · <strong>Faltas semanais pendentes:</strong> '+weeklyPending+' · <strong>Total conciliado:</strong> '+(absences.length+weeklyConfirmed)+' · <strong>Reposições utilizadas:</strong> '+madeUp+' de '+limit+'<p><small>Os resumos semanais não informam o dia exato. O total conciliado desconta sobreposições de faltas datadas dentro da mesma semana.</small></p></div><table><thead><tr><th>Data</th><th>Situação</th><th>Professor</th><th>Detalhes</th></tr></thead><tbody>'+unifiedRows.map(r=>r.kind==='weekly'?'<tr class="absence"><td>Semana '+esc(r.week.week_start.split('-').reverse().join('/'))+' a '+esc(r.week.week_end.split('-').reverse().join('/'))+'</td><td>'+(r.week.status==='excused'?'Falta desconsiderada':esc(r.week.missing_classes)+' falta(s) apurada(s) · '+esc(weeklyStatus[r.week.status]||r.week.status))+'</td><td>—</td><td>Resumo semanal sem data individual'+(r.week.notes?' · '+esc(r.week.notes):'')+'</td></tr>':r.kind==='presence'?'<tr><td>'+esc(r.date.split('-').reverse().join('/'))+' '+esc(r.time)+'</td><td>Presença confirmada</td><td>'+esc(r.professor)+'</td><td>'+(r.source==='facial'?'Reconhecimento facial':'Registro manual')+'</td></tr>':'<tr class="absence"><td>'+esc(r.date.split('-').reverse().join('/'))+'</td><td>'+esc(statusLabel[r.status]||r.status)+'</td><td>—</td><td>'+(r.makeup_date?'Reposta em '+esc(r.makeup_date.split('-').reverse().join('/'))+'. ':'')+esc(r.note||'')+'</td></tr>').join('')+'</tbody></table></body></html>');
 popup.document.close();popup.focus();setTimeout(()=>popup.print(),300);
});

function renewalDates(student){
 const format=date=>date?date.split('-').reverse().join('/'):'Sem registro';
 return '<p><strong>Início do pacote:</strong> '+esc(format(student.plan_started_on))+
  ' · <strong>Renovado em:</strong> '+esc(format(student.plan_renewed_on))+'</p>';
}
function editPilatesRenewalButton(student){
 return staff?.role==='admin'&&student.plan_started_on&&student.plan_expires_on
  ?' <button type="button" class="secondary" data-edit-renewal="'+esc(student.id)+'">Editar lançamento</button>':'';
}
document.addEventListener('click',async e=>{
 const b=e.target.closest('[data-renew-monthly],[data-edit-renewal]');
 if(!b||b.disabled||staff?.role==='professional')return;
 const editing=b.hasAttribute('data-edit-renewal');
 if(editing&&staff?.role!=='admin')return;
 const student=data.students.find(s=>s.id===(editing?b.dataset.editRenewal:b.dataset.renewMonthly));
 if(!student||!student.pilates_plan?.startsWith('monthly_'))return;
 const fmt=d=>d?d.split('-').reverse().join('/'):'Não informado';
 let payment=null;
 let lookupMessage='';
 if(editing){
  b.disabled=true;
  try{
   const params=new URLSearchParams({
    select:'id,amount,method,paid_on,installments,competence_month',student_id:'eq.'+student.id,
    kind:'eq.income',category:'eq.pagamento',limit:'2',
    description:'eq.Renovação de Pilates · '+fmt(student.plan_started_on)+' a '+fmt(student.plan_expires_on)
   });
   const matches=await api('/rest/v1/ledger?'+params);
   if(matches.length===1)payment=matches[0];
   else lookupMessage=matches.length?
    'Há mais de um lançamento para essa vigência. Confira os registros em Financeiro.':
    'Este pacote não tem um lançamento de renovação vinculado. Consulte os pagamentos em Financeiro.';
  }catch(err){lookupMessage='Não foi possível consultar o lançamento: '+err.message;}
  finally{b.disabled=false;}
 }
 const old=document.getElementById('monthlyRenewDialog');if(old)old.remove();
 const dialog=document.createElement('dialog');dialog.id='monthlyRenewDialog';
 dialog.style.cssText='width:min(92vw,520px);max-height:90vh;overflow:auto;border:1px solid #d9e5df;border-radius:16px;padding:0;box-shadow:0 22px 65px #0003;color:#163d32;background:white';
 if(editing&&!payment){
  dialog.innerHTML='<form method="dialog" style="padding:26px;display:grid;gap:12px">'+
   '<h2>Detalhes do pacote</h2><p><strong>'+esc(student.name)+'</strong></p>'+
   renewalDates(student)+'<p><strong>Vencimento:</strong> '+esc(fmt(student.plan_expires_on))+'</p>'+
   '<p role="status">'+esc(lookupMessage)+'</p><button type="submit">Fechar</button></form>';
  document.body.append(dialog);
  dialog.addEventListener('close',()=>dialog.remove(),{once:true});
  dialog.showModal();
  return;
 }
 const suggested=editing?student.plan_started_on:suggestedRenewalStart(student);
 const suggestedEnd=editing?student.plan_expires_on:addCalendarDays(suggested,29);
 const canRecordPayment=staff?.role==='admin';
 const planPrice={monthly_1:100,monthly_2:160,monthly_3:190}[student.pilates_plan];
 const paidToday=day(new Date());
 dialog.innerHTML='<form id="monthlyRenewForm" style="padding:26px;display:grid;gap:17px">'+
 '<div><h2 style="margin:0 0 6px;font-size:22px;color:#153e32"> '+(editing?'Editar lançamento de Pilates':'Renovar pacote de Pilates')+'</h2><p style="margin:0;color:#586d63">Aluno: <strong>'+esc(student.name)+'</strong></p></div>'+
 '<div style="background:#f2f7f4;border-radius:10px;padding:12px 14px;font-size:14px"><strong>Pacote atual</strong><div>De '+esc(fmt(student.plan_started_on))+' até '+esc(fmt(student.plan_expires_on))+'</div>'+(editing?renewalDates(student):'<small>As presenças anteriores serão preservadas.</small>')+'</div>'+
 '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(175px,1fr));gap:14px">'+
 '<label style="display:grid;gap:7px;font-weight:600">Início da renovação<input name="start" type="date" required value="'+esc(suggested)+'" style="width:100%;box-sizing:border-box;padding:11px;border:1px solid #bccfc5;border-radius:8px;font:inherit"></label>'+
 '<label style="display:grid;gap:7px;font-weight:600">Válido até<input name="end" type="date" required value="'+esc(suggestedEnd)+'" style="width:100%;box-sizing:border-box;padding:11px;border:1px solid #bccfc5;border-radius:8px;font:inherit"></label></div>'+
 (canRecordPayment?
 '<fieldset style="display:grid;gap:12px;border:1px solid #d9e5df;border-radius:8px"><legend>Pagamento recebido</legend>'+
 '<label>Valor total (R$)<input name="amount" type="number" min="0.01" max="9999999999.99" step="0.01" required value="'+esc(payment?.amount??planPrice)+'"></label>'+
 '<label>Data do pagamento<input name="paid_on" type="date" required value="'+esc(payment?.paid_on??paidToday)+'" max="'+esc(paidToday)+'"></label>'+
 '<label>Mês de competência<input name="competence_month" type="month" required value="'+esc((payment?.competence_month??payment?.paid_on??paidToday).slice(0,7))+'"></label>'+
 '<label>Forma de pagamento<select name="method" required><option value="">Selecione</option>'+
 ['Pix','Dinheiro','Cartão','Transferência','Boleto'].map(method=>'<option'+(method===payment?.method?' selected':'')+'>'+method+'</option>').join('')+'</select></label>'+
 '<label>Parcelas no cartão<input name="installments" type="number" min="1" max="24" step="1" value="'+esc(payment?.installments??1)+'"></label>'+
 (editing?'':'<label><input name="already_recorded" type="checkbox" style="width:auto"> Pagamento já lançado no Financeiro</label>')+'</fieldset>':
 '<p style="margin:0;font-size:13px;color:#586d63">O lançamento no Financeiro é feito pelo administrador.</p>')+
 '<p id="monthlyRenewError" role="alert" style="margin:0;color:#a32626" hidden></p>'+
 '<div style="display:flex;justify-content:flex-end;gap:10px;flex-wrap:wrap"><button type="button" class="secondary" id="monthlyRenewCancel">Cancelar</button>'+
 '<button type="submit" id="monthlyRenewSubmit">'+(editing?'Salvar alterações':'Confirmar renovação')+'</button></div></form>';
 document.body.append(dialog);
 const form=dialog.querySelector('form'),startInput=form.elements.start,endInput=form.elements.end;
 const submitButton=dialog.querySelector('#monthlyRenewSubmit');
 let saving=false;
 const shouldRecordPayment=()=>canRecordPayment&&!form.elements.already_recorded?.checked;
 function syncPaymentFields(){
  submitButton.disabled=saving;
  if(!canRecordPayment)return;
  const {method,installments,amount,paid_on,competence_month,already_recorded}=form.elements;
  const record=shouldRecordPayment();
  if(already_recorded)already_recorded.disabled=saving;
  for(const input of [method,amount,paid_on,competence_month])input.disabled=!record||saving;
  installments.disabled=!record||method.value!=='Cartão'||saving;
 }
 if(canRecordPayment){
  if(!editing)form.elements.already_recorded.onchange=syncPaymentFields;
  form.elements.method.onchange=syncPaymentFields;
 }
 syncPaymentFields();
 const error=dialog.querySelector('#monthlyRenewError');
 const showError=message=>{error.textContent=message;error.hidden=false;};
 const close=()=>dialog.close();
 dialog.querySelector('#monthlyRenewCancel').onclick=()=>{if(!saving)close();};
 dialog.addEventListener('cancel',event=>{if(saving)event.preventDefault();});
 dialog.addEventListener('close',()=>dialog.remove(),{once:true});
 let previousStart=suggested;
 startInput.addEventListener('change',()=>{
  if(!startInput.value)return;
  const minimumEnd=addCalendarDays(startInput.value,29);
  if(!endInput.value||endInput.value===addCalendarDays(previousStart,29)||endInput.value<minimumEnd)endInput.value=minimumEnd;
  previousStart=startInput.value;
 });
 form.onsubmit=async event=>{
  event.preventDefault();
  if(saving)return;
  error.hidden=true;
  const recordPayment=shouldRecordPayment();
  const method=form.elements.method?.value;
  if(recordPayment&&!method)return showError('Escolha a forma de pagamento.');
  const start=startInput.value,end=endInput.value;
  if(!start||!end||end<start)return showError('Informe datas válidas. O vencimento deve ser igual ou posterior ao início.');
  const minimumEnd=addCalendarDays(start,29);
  if(end<minimumEnd)return showError(monthlyPackageDateMessage(minimumEnd));
  if(!editing&&student.plan_expires_on&&start<=student.plan_expires_on&&!confirm('A nova vigência se sobrepõe ao pacote atual. Deseja continuar?'))return;
  saving=true;
  syncPaymentFields();
  try{
   if(recordPayment){
    const {amount,paid_on,competence_month,installments}=form.elements;
    const rpc=editing?'edit_pilates_renewal':'renew_monthly_package_with_payment';
    await api('/rest/v1/rpc/'+rpc,{method:'POST',headers:{Prefer:'return=minimal'},body:JSON.stringify({
     p_student_id:student.id,p_plan:student.pilates_plan,
     p_previous_start:student.plan_started_on||null,p_previous_end:student.plan_expires_on||null,
     p_start:start,p_end:end,...(editing?{p_payment:payment}:{}),p_amount:Number(amount.value),p_paid_on:paid_on.value,
     p_competence_month:competence_month.value+'-01',
     p_method:method,p_installments:method==='Cartão'?Number(installments.value||1):1
    })});
   }else{
    await api('/rest/v1/rpc/renew_monthly_package',{method:'POST',headers:{Prefer:'return=minimal'},body:JSON.stringify({
     p_student_id:student.id,p_plan:student.pilates_plan,
     p_previous_start:student.plan_started_on||null,p_previous_end:student.plan_expires_on||null,
     p_start:start,p_end:end
    })});
   }
   close();
   try{await reload();}catch{notify('Alteração salva. Recarregue a página para atualizar os dados.');return;}
   notify(editing?'Lançamento atualizado. Pacote válido até '+fmt(end)+'.':'Pacote renovado até '+fmt(end)+'. '+(recordPayment?'Pagamento registrado no Financeiro.':'Histórico preservado.'));
  }catch(err){showError('Não foi possível salvar: '+(err.message||err));}finally{saving=false;syncPaymentFields();}
 };
 dialog.showModal();
});
document.addEventListener('click',async e=>{
 const b=e.target.closest('[data-renew-classes]');if(!b||staff?.role==='professional')return;
 const s=data.students.find(s=>s.id===b.dataset.renewClasses);if(!s)return;
 if(!confirm('Renovar o pacote de teste de '+s.name+' com 2 novas aulas? O histórico será preservado. Esta ação não lança pagamento.'))return;
 b.disabled=true;try{const rows=await api('/rest/v1/students?id=eq.'+s.id+'&plan_renewal_count=eq.'+s.plan_renewal_count,{method:'PATCH',body:JSON.stringify({plan_renewal_count:s.plan_renewal_count+1})});if(!rows?.length)throw Error('Cadastro atualizado por outra pessoa. Recarregue e confira.');await reload();notify('Pacote renovado. O teste permite horário livre; o conector sincronizará a liberação.');}catch(err){notify(err.message);}finally{b.disabled=false;}
});
