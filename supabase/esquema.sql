-- =====================================================================
-- BASE DE DATOS DEL CONSULTORIO (Supabase / PostgreSQL)
-- Cómo usarlo: en Supabase entra a "SQL Editor", pega TODO este archivo
-- y dale "Run". Se puede correr una sola vez en un proyecto nuevo.
-- =====================================================================


-- ---------------------------------------------------------------------
-- 1. TABLA DE CITAS
-- ---------------------------------------------------------------------
create table public.citas (
  id           bigint generated always as identity primary key,
  creada_en    timestamptz not null default now(),
  fecha        date        not null,
  hora         time        not null,
  tratamiento  text        not null check (char_length(tratamiento) between 2 and 60),
  nombre       text        not null check (char_length(nombre) between 2 and 80),
  telefono     text        not null check (telefono ~ '^[0-9]{10}$'),   -- 10 dígitos, sin lada de país
  primera_vez  boolean     not null default true,
  estado       text        not null default 'pendiente'
               check (estado in ('pendiente', 'confirmada', 'cancelada', 'atendida', 'no_asistio')),
  notas        text        check (char_length(notas) <= 500)            -- solo el doctor las escribe
);

-- Evita que dos personas aparten el mismo día y hora.
-- Las citas canceladas no cuentan, así ese horario vuelve a quedar libre.
create unique index citas_horario_unico
  on public.citas (fecha, hora)
  where estado <> 'cancelada';

create index citas_por_fecha on public.citas (fecha, hora);


-- ---------------------------------------------------------------------
-- 2. QUIÉN ES PERSONAL DEL CONSULTORIO
--    Solo los usuarios que estén en esta tabla pueden ver las citas.
--    (Tener cuenta en Supabase no basta: hay que estar aquí.)
-- ---------------------------------------------------------------------
create table public.personal (
  user_id  uuid primary key references auth.users (id) on delete cascade,
  nombre   text not null
);

alter table public.personal enable row level security;
-- Sin políticas: nadie la puede leer ni cambiar desde la página.
-- Tú la llenas a mano desde el SQL Editor (ver la guía).

-- Función de ayuda: ¿el usuario que hizo la petición es personal?
-- "security definer" = corre con permisos del dueño, para poder
-- leer la tabla personal aunque esté bloqueada.
create or replace function public.es_personal()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (select 1 from public.personal where user_id = auth.uid());
$$;


-- ---------------------------------------------------------------------
-- 3. SEGURIDAD DE LA TABLA CITAS (Row Level Security)
--    Regla de oro: el público puede CREAR una cita, pero NUNCA leer
--    las citas de otros (nombres y teléfonos son datos personales).
-- ---------------------------------------------------------------------
alter table public.citas enable row level security;

-- Público (página web, usuario "anon"): solo puede crear citas
-- pendientes, de hoy a 60 días, y sin notas.
create policy "publico crea citas"
  on public.citas for insert
  to anon
  with check (
    estado = 'pendiente'
    and notas is null
    and fecha >= (now() at time zone 'America/Mexico_City')::date
    and fecha <= (now() at time zone 'America/Mexico_City')::date + 60
  );

-- Personal del consultorio: ve, cambia y también puede crear citas
-- (por ejemplo, las que le piden por teléfono).
create policy "personal ve citas"
  on public.citas for select
  to authenticated
  using (public.es_personal());

create policy "personal crea citas"
  on public.citas for insert
  to authenticated
  with check (public.es_personal());

create policy "personal actualiza citas"
  on public.citas for update
  to authenticated
  using (public.es_personal())
  with check (public.es_personal());

-- No hay política de DELETE: nadie borra citas, se cancelan.
-- Así queda el historial.


-- ---------------------------------------------------------------------
-- 4. HORARIOS OCUPADOS (lo único que la página pública puede leer)
--    Regresa solo fecha y hora, sin nombres ni teléfonos.
-- ---------------------------------------------------------------------
create or replace function public.horarios_ocupados(desde date, hasta date)
returns table (fecha date, hora time)
language sql
stable
security definer
set search_path = public
as $$
  select c.fecha, c.hora
  from public.citas c
  where c.estado <> 'cancelada'
    and c.fecha between desde and hasta
    and hasta - desde <= 62;          -- no deja pedir rangos enormes
$$;

revoke all on function public.horarios_ocupados(date, date) from public;
grant execute on function public.horarios_ocupados(date, date) to anon, authenticated;

revoke all on function public.es_personal() from public;
grant execute on function public.es_personal() to authenticated;


-- ---------------------------------------------------------------------
-- 5. TIEMPO REAL
--    Para que el panel del doctor se entere al instante de citas nuevas.
-- ---------------------------------------------------------------------
alter publication supabase_realtime add table public.citas;
