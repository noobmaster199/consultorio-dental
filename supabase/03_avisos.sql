-- =====================================================================
-- AVISOS AL CELULAR DEL DOCTOR (aunque la app esté cerrada)
-- Correr DESPUÉS de esquema.sql y 02_antispam.sql.
-- Cómo usarlo: SQL Editor > pega todo > Run.
--
-- Cada celular donde el doctor toca "Activar avisos" queda guardado
-- aquí como una "suscripción". Cuando llega una cita, la función
-- avisar-cita le manda la notificación a todas las suscripciones.
-- =====================================================================

create table public.suscripciones_push (
  id          bigint generated always as identity primary key,
  creada_en   timestamptz not null default now(),
  user_id     uuid not null references auth.users (id) on delete cascade default auth.uid(),
  endpoint    text not null unique,      -- la "dirección" del celular en el servicio de avisos
  p256dh      text not null,             -- llaves de cifrado del celular
  auth        text not null,
  dispositivo text                       -- ej. "Android · Chrome", para saber cuál es cuál
);

alter table public.suscripciones_push enable row level security;

-- Solo el personal puede registrar SU celular, y ver o borrar los suyos.
-- Nadie del público puede ni ver ni tocar esta tabla.
create policy "personal registra su celular"
  on public.suscripciones_push for insert
  to authenticated
  with check (public.es_personal() and user_id = auth.uid());

create policy "personal ve sus celulares"
  on public.suscripciones_push for select
  to authenticated
  using (user_id = auth.uid());

create policy "personal actualiza sus celulares"
  on public.suscripciones_push for update
  to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

create policy "personal borra sus celulares"
  on public.suscripciones_push for delete
  to authenticated
  using (user_id = auth.uid());
