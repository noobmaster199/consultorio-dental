-- =====================================================================
-- REGLAS, AVISOS, ANTICIPO Y BLOQUEOS (todo en un solo archivo)
-- Correr DESPUÉS de esquema.sql. Se puede correr las veces que quieras:
-- no duplica nada (por eso ves tantos "if not exists" y "drop ... if exists").
--
-- Reemplaza a los archivos viejos 02_antispam, 03_avisos, 04_captcha y
-- 05_anticipo. Si ya corriste alguno, no pasa nada: este los pone al día.
--
-- Lo que hace:
--   1. Columnas nuevas en citas (origen, anticipo, aviso enviado, liberada por el sistema)
--   2. Tabla de bloqueos (vacaciones, comida, días cerrados)
--   3. Tabla de celulares que reciben avisos (Web Push)
--   4. Tabla de intentos por IP (antispam en el servidor)
--   5. Reglas de cada cita nueva (el "disparador" proteger_citas)
--   6. Horarios ocupados (incluye los bloqueos)
--   7. Lista de espera ("avísame si se libera un lugar")
--   8. Revisiones cada 6 meses (a quién invitar)
--   9. Liberar anticipos no pagados y limpiar datos viejos (pg_cron)
-- =====================================================================


-- ---------------------------------------------------------------------
-- 1. COLUMNAS NUEVAS EN CITAS
-- ---------------------------------------------------------------------
alter table public.citas
  add column if not exists origen          text    not null default 'web'
                                           check (origen in ('web', 'consultorio')),  -- quién la capturó
  add column if not exists anticipo        integer not null default 0
                                           check (anticipo between 0 and 20000),      -- en pesos
  add column if not exists anticipo_pagado boolean not null default false,
  add column if not exists pago_id         text,                                       -- número de pago de Mercado Pago
  add column if not exists avisada         boolean not null default false,             -- ya se mandó el aviso push
  -- true = la canceló el SISTEMA (no pagó el anticipo a tiempo). La función pago-mp
  -- la usa para saber si puede reactivar la cita cuando el pago llega tarde.
  -- Antes se decidía buscando un texto en las notas, y eso fallaba si la doctora
  -- reabría la cita y luego la cancelaba ella (la nota vieja seguía ahí).
  add column if not exists liberada_por_sistema boolean not null default false;


-- ---------------------------------------------------------------------
-- 2. BLOQUEOS: días u horas en que NO se puede agendar
--    hora vacía (null) = todo el día bloqueado
-- ---------------------------------------------------------------------
create table if not exists public.bloqueos (
  id         bigint generated always as identity primary key,
  creada_en  timestamptz not null default now(),
  fecha      date not null,
  hora       time,
  motivo     text check (char_length(motivo) <= 80),
  creado_por uuid references auth.users (id) on delete set null default auth.uid()
);
create unique index if not exists bloqueos_unico on public.bloqueos (fecha, coalesce(hora, '00:00'::time), (hora is null));

alter table public.bloqueos enable row level security;
drop policy if exists "personal maneja bloqueos" on public.bloqueos;
create policy "personal maneja bloqueos"
  on public.bloqueos for all
  to authenticated
  using (public.es_personal())
  with check (public.es_personal());


-- ---------------------------------------------------------------------
-- 3. CELULARES QUE RECIBEN AVISOS (Web Push)
-- ---------------------------------------------------------------------
create table if not exists public.suscripciones_push (
  id          bigint generated always as identity primary key,
  creada_en   timestamptz not null default now(),
  user_id     uuid not null references auth.users (id) on delete cascade default auth.uid(),
  endpoint    text not null unique,      -- la "dirección" del celular en el servicio de avisos
  p256dh      text not null,             -- llaves de cifrado del celular
  auth        text not null,
  dispositivo text                       -- ej. "Android · Chrome"
);
alter table public.suscripciones_push enable row level security;

drop policy if exists "personal registra su celular"     on public.suscripciones_push;
drop policy if exists "personal ve sus celulares"        on public.suscripciones_push;
drop policy if exists "personal actualiza sus celulares" on public.suscripciones_push;
drop policy if exists "personal borra sus celulares"     on public.suscripciones_push;
create policy "personal registra su celular" on public.suscripciones_push for insert to authenticated
  with check (public.es_personal() and user_id = auth.uid());
create policy "personal ve sus celulares" on public.suscripciones_push for select to authenticated
  using (user_id = auth.uid());
create policy "personal actualiza sus celulares" on public.suscripciones_push for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy "personal borra sus celulares" on public.suscripciones_push for delete to authenticated
  using (user_id = auth.uid());

-- Si alguien deja de ser personal, sus celulares dejan de recibir avisos
create or replace function public.quitar_celulares_de_exempleado()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  delete from public.suscripciones_push where user_id = old.user_id;
  return old;
end;
$$;
drop trigger if exists al_quitar_personal on public.personal;
create trigger al_quitar_personal after delete on public.personal
  for each row execute function public.quitar_celulares_de_exempleado();


-- ---------------------------------------------------------------------
-- 4. INTENTOS POR IP (los usa la función apartar-cita)
--    Sin políticas: solo el servidor (service_role) la lee y escribe.
-- ---------------------------------------------------------------------
create table if not exists public.intentos (
  id bigint generated always as identity primary key,
  ip text not null,
  en timestamptz not null default now()
);
create index if not exists intentos_ip_en on public.intentos (ip, en);
alter table public.intentos enable row level security;


-- ---------------------------------------------------------------------
-- 5. REGLAS DE CADA CITA NUEVA
-- ---------------------------------------------------------------------

-- ¿Ese día y hora están dentro del horario del consultorio?
-- ⚠️ Si cambias el horario, cámbialo TAMBIÉN en script.js (HORAS_SEMANA y HORAS_SABADO).
create or replace function public.horario_valido(f date, h time)
returns boolean language sql immutable as $$
  select case extract(dow from f)
    when 0 then false                                                       -- domingo cerrado
    when 6 then h in ('09:00','10:00','11:00','12:00','13:00')              -- sábado
    else        h in ('09:00','10:00','11:00','12:00','13:00','16:00','17:00','18:00')
  end;
$$;

create or replace function public.proteger_citas()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  ahora_mx timestamp := now() at time zone 'America/Mexico_City';
  hoy date := ahora_mx::date;
  limite_por_hora constant int := 12;   -- cámbialo según el tamaño del consultorio
begin
  -- El personal sí puede capturar lo que quiera (citas por teléfono, fuera de horario, etc.)
  if auth.uid() is not null and public.es_personal() then
    new.origen := 'consultorio';
    return new;
  end if;

  new.origen := 'web';

  -- Campos que SOLO pone el servidor (aunque el navegador los mande):
  --  * creada_en: siempre la hora real. Si alguien manda una fecha falsa,
  --    con 2000-01-01 se salta el freno por hora, y con 2099 hace que el freno
  --    cuente esas citas "para siempre" y bloquee la agenda de todos.
  --  * liberada_por_sistema: solo la pone el cron (liberar_anticipos_vencidos).
  new.creada_en := now();
  new.liberada_por_sistema := false;
  --  * anticipo: solo lo decide la función apartar-cita, que entra con el rol
  --    service_role. Si quien inserta es el público (anon) o alguien con cuenta,
  --    el anticipo es 0. OJO: aquí NO sirve current_user, porque dentro de una
  --    función "security definer" current_user es el DUEÑO de la función.
  --    El rol de quien hizo la petición queda en la variable 'role'.
  if coalesce(current_setting('role', true), 'none') in ('anon', 'authenticated') then
    new.anticipo := 0;
  end if;

  -- Un "candado": si llegan dos citas al mismo tiempo, se revisan una por una.
  -- Sin esto, dos peticiones simultáneas podrían saltarse los límites.
  perform pg_advisory_xact_lock(hashtext('citas_publicas'));

  -- Reglas básicas de una cita del público
  -- ⚠️ La lista de tratamientos debe ser igual a la de script.js y apartar-cita
  if new.tratamiento not in ('Valoración', 'Limpieza dental', 'Resina', 'Blanqueamiento',
                             'Valoración de ortodoncia', 'Tengo dolor (urgencia)')
     or new.estado <> 'pendiente' or new.notas is not null
     or new.anticipo_pagado or new.pago_id is not null or new.avisada
     or new.fecha > hoy + 60
     or not public.horario_valido(new.fecha, new.hora)
     or (new.fecha + new.hora) <= ahora_mx then
    raise exception 'CITA_INVALIDA' using errcode = 'P0001';
  end if;

  -- Día u hora bloqueados por la doctora
  if exists (select 1 from public.bloqueos b
             where b.fecha = new.fecha and (b.hora is null or b.hora = new.hora)) then
    raise exception 'OCUPADO' using errcode = 'P0001';
  end if;

  -- Regla 1: una cita activa por número
  if exists (
    select 1 from public.citas
    where telefono = new.telefono
      and estado in ('pendiente', 'confirmada')
      and fecha >= hoy
  ) then
    raise exception 'LIMITE_TELEFONO' using errcode = 'P0001';
  end if;

  -- Regla 2: freno si llegan demasiadas citas de la web en una hora
  -- (solo cuenta las de la web que siguen activas)
  if (
    select count(*) from public.citas
    where origen = 'web' and estado <> 'cancelada'
      and creada_en > now() - interval '1 hour'
  ) >= limite_por_hora then
    raise exception 'DEMASIADAS_CITAS' using errcode = 'P0001';
  end if;

  return new;
end;
$$;

drop trigger if exists antes_de_crear_cita on public.citas;
create trigger antes_de_crear_cita
  before insert on public.citas
  for each row execute function public.proteger_citas();


-- ---------------------------------------------------------------------
-- 6. HORARIOS OCUPADOS (lo único que la página pública puede leer)
--    Incluye citas activas y bloqueos. Sin nombres ni teléfonos.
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
    and hasta - desde <= 62
  union
  -- bloqueos de una hora
  select b.fecha, b.hora
  from public.bloqueos b
  where b.hora is not null and b.fecha between desde and hasta and hasta - desde <= 62
  union
  -- bloqueos de todo el día: se regresan todas las horas
  select b.fecha, h.hora
  from public.bloqueos b
  cross join (values ('09:00'::time),('10:00'),('11:00'),('12:00'),('13:00'),('16:00'),('17:00'),('18:00')) as h(hora)
  where b.hora is null and b.fecha between desde and hasta and hasta - desde <= 62;
$$;


-- ---------------------------------------------------------------------
-- 7. LISTA DE ESPERA
--    Cuando un día está lleno, el paciente deja su nombre y WhatsApp.
--    Si la doctora cancela una cita ese día, el panel le enseña quién
--    espera (en orden de llegada) y ella le avisa con un toque (wa.me).
--
--    Misma regla de oro que las citas: el público solo puede ANOTARSE,
--    nunca leer la lista (son nombres y teléfonos de otras personas).
-- ---------------------------------------------------------------------
create table if not exists public.lista_espera (
  id          bigint generated always as identity primary key,
  creada_en   timestamptz not null default now(),   -- el orden de llegada sale de aquí
  fecha       date not null,                         -- el día que quiere
  hora        time,                                  -- hora preferida (vacía = cualquier hora)
  nombre      text not null check (char_length(nombre) between 2 and 80),
  telefono    text not null check (telefono ~ '^[0-9]{10}$'),
  estado      text not null default 'esperando'
              check (estado in ('esperando', 'avisado', 'cerrada')),
  avisada_en  timestamptz                            -- cuándo le escribió la doctora
);
-- Una sola anotación ACTIVA por teléfono y día. Las cerradas no cuentan
-- (así la misma persona se puede volver a anotar si se cerró la suya).
-- El índice es el "seguro" final: aunque lleguen dos al mismo tiempo, solo entra una.
create unique index if not exists lista_espera_una_por_dia
  on public.lista_espera (telefono, fecha) where estado <> 'cerrada';
create index if not exists lista_espera_por_fecha on public.lista_espera (fecha, creada_en);

alter table public.lista_espera enable row level security;
-- Doble cerradura: además de las reglas (RLS), al público le quitamos de raíz
-- el permiso de leer, cambiar o borrar. Lo único que le dejamos es INSERTAR.
revoke all on public.lista_espera from anon;
grant insert on public.lista_espera to anon;

-- Personal del consultorio: ve, cambia (avisado / cerrada) y borra.
drop policy if exists "personal maneja lista de espera" on public.lista_espera;
create policy "personal maneja lista de espera"
  on public.lista_espera for all
  to authenticated
  using (public.es_personal())
  with check (public.es_personal());

-- Público SIN captcha (Pasos 1-9 de la guía): puede anotarse directo, igual
-- que las citas antes de 03_cerrar_puerta.sql. Las reglas las pone el disparador.
-- OJO: si ya corriste 03_cerrar_puerta.sql (captcha), la puerta de las citas ya
-- está cerrada y aquí NO abrimos la de la lista: así volver a correr este archivo
-- nunca deja a los bots saltarse el captcha. Con captcha, la lista de espera
-- pasa por la función apartar-cita (modo "espera"), igual que las citas.
drop policy if exists "publico se anota en espera" on public.lista_espera;
do $$
begin
  if exists (select 1 from pg_policies
             where schemaname = 'public' and tablename = 'citas' and policyname = 'publico crea citas') then
    create policy "publico se anota en espera"
      on public.lista_espera for insert
      to anon
      with check (estado = 'esperando' and avisada_en is null);
  end if;
end $$;

create or replace function public.proteger_lista_espera()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  ahora_mx timestamp := now() at time zone 'America/Mexico_City';
  hoy date := ahora_mx::date;
  max_dias_por_telefono constant int := 3;    -- días distintos que un mismo número puede esperar
  limite_por_hora       constant int := 30;   -- freno si llegan demasiadas anotaciones en una hora
begin
  -- El personal puede anotar a quien quiera (por ejemplo, alguien que llamó)
  if auth.uid() is not null and public.es_personal() then
    return new;
  end if;

  -- Campos que SOLO pone el servidor (aunque el navegador los mande).
  -- Si alguien pudiera fijar creada_en en el año 2000, se saltaría la fila
  -- y quedaría primero en la lista; con 'avisado' fingiría que ya le avisaron.
  new.creada_en  := now();
  new.estado     := 'esperando';
  new.avisada_en := null;

  -- Nombre: sin saltos de línea ni caracteres de control (con un salto de línea
  -- alguien podría "inventar" renglones en el WhatsApp que le manda la doctora),
  -- y al menos 2 letras visibles (no vale un nombre hecho de espacios invisibles).
  new.nombre := btrim(new.nombre);
  if new.nombre ~ '[[:cntrl:]\u2028\u2029]'
     or char_length(regexp_replace(new.nombre, '[[:space:]\u00AD\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]', '', 'g')) < 2 then
    raise exception 'ESPERA_INVALIDA' using errcode = 'P0001';
  end if;

  -- Día: de hoy a 60 días (hora de México), nunca domingo, y que no haya pasado.
  -- Si dice hora, debe ser una hora real de la agenda; si no, basta con que
  -- todavía quede la última hora de ese día (18:00 entre semana, 13:00 sábado).
  if new.fecha < hoy or new.fecha > hoy + 60
     or extract(dow from new.fecha) = 0
     or (new.hora is not null and not public.horario_valido(new.fecha, new.hora))
     or (new.fecha + coalesce(new.hora, case when extract(dow from new.fecha) = 6
                                             then '13:00'::time else '18:00'::time end)) <= ahora_mx then
    raise exception 'ESPERA_INVALIDA' using errcode = 'P0001';
  end if;

  -- Día (u hora) bloqueado por la doctora: no tiene caso esperar
  if exists (select 1 from public.bloqueos b
             where b.fecha = new.fecha and (b.hora is null or b.hora = new.hora)) then
    raise exception 'ESPERA_INVALIDA' using errcode = 'P0001';
  end if;

  -- Mismo candado que las citas: las anotaciones simultáneas se revisan de una en una
  perform pg_advisory_xact_lock(hashtext('lista_espera_publica'));

  -- Ya estaba anotado ese día: no se guarda otra vez, pero tampoco damos error.
  -- Así nadie puede "preguntar" si un número ajeno está en la lista (privacidad)
  -- y el paciente que toca dos veces ve el mismo "¡Listo!".
  -- (return null en un disparador BEFORE = "no guardes esta fila, sin error")
  if exists (select 1 from public.lista_espera
             where telefono = new.telefono and fecha = new.fecha and estado <> 'cerrada') then
    return null;
  end if;

  -- Un mismo número no puede apartar "lugar en la fila" en muchos días
  if (select count(*) from public.lista_espera
      where telefono = new.telefono and estado <> 'cerrada' and fecha >= hoy) >= max_dias_por_telefono then
    raise exception 'LIMITE_ESPERA' using errcode = 'P0001';
  end if;

  -- Freno general (un bot que cambia de número en cada intento)
  if (select count(*) from public.lista_espera
      where creada_en > now() - interval '1 hour') >= limite_por_hora then
    raise exception 'DEMASIADAS_CITAS' using errcode = 'P0001';
  end if;

  return new;
end;
$$;

drop trigger if exists antes_de_anotar_espera on public.lista_espera;
create trigger antes_de_anotar_espera
  before insert on public.lista_espera
  for each row execute function public.proteger_lista_espera();


-- ---------------------------------------------------------------------
-- 8. REVISIONES CADA 6 MESES
--    Pacientes cuya última cita ATENDIDA fue hace 6 meses o más y que no
--    tienen una cita próxima. La doctora los invita por WhatsApp desde el panel.
--    revisiones_avisadas guarda a quién ya se invitó, para que no vuelva a
--    salir en la lista durante 30 días. Solo el personal la ve.
-- ---------------------------------------------------------------------
create table if not exists public.revisiones_avisadas (
  telefono    text primary key check (telefono ~ '^[0-9]{10}$'),
  avisado_en  timestamptz not null default now(),
  avisado_por uuid references auth.users (id) on delete set null default auth.uid()
);
alter table public.revisiones_avisadas enable row level security;
revoke all on public.revisiones_avisadas from anon;   -- el público no tiene nada que hacer aquí
drop policy if exists "personal maneja revisiones" on public.revisiones_avisadas;
create policy "personal maneja revisiones"
  on public.revisiones_avisadas for all
  to authenticated
  using (public.es_personal())
  with check (public.es_personal());

-- La fecha del aviso la pone la base de datos (la de "ahora"), no el celular:
-- un celular con el reloj mal podría esconder a un paciente meses.
create or replace function public.fecha_de_aviso()
returns trigger language plpgsql set search_path = public as $$
begin
  new.avisado_en := now();
  new.avisado_por := auth.uid();
  return new;
end;
$$;
drop trigger if exists al_marcar_revision on public.revisiones_avisadas;
create trigger al_marcar_revision
  before insert or update on public.revisiones_avisadas
  for each row execute function public.fecha_de_aviso();

-- La lista se calcula aquí (en la base de datos) y no en el panel, porque el
-- panel solo carga citas de hoy a 60 días y aquí hay que ver TODO el historial.
-- "security definer" para leer todas las citas, pero solo regresa algo si quien
-- pregunta es personal: a cualquier otro le regresa la lista vacía.
create or replace function public.pacientes_para_revision()
returns table (telefono text, nombre text, tratamiento text, fecha date)
language sql
stable
security definer
set search_path = public
as $$
  with ultima as (
    -- la última cita atendida de cada teléfono (distinct on = "una por teléfono")
    select distinct on (c.telefono) c.telefono, c.nombre, c.tratamiento, c.fecha
    from public.citas c
    where c.estado = 'atendida'
    order by c.telefono, c.fecha desc, c.hora desc
  )
  select u.telefono, u.nombre, u.tratamiento, u.fecha
  from ultima u
  where public.es_personal()
    and u.fecha <= ((now() at time zone 'America/Mexico_City')::date - interval '6 months')::date
    -- sin cita próxima por confirmar o confirmada
    and not exists (select 1 from public.citas f
                    where f.telefono = u.telefono and f.estado in ('pendiente', 'confirmada')
                      and f.fecha >= (now() at time zone 'America/Mexico_City')::date)
    -- no se le avisó en los últimos 30 días
    and not exists (select 1 from public.revisiones_avisadas r
                    where r.telefono = u.telefono and r.avisado_en > now() - interval '30 days')
  order by u.fecha
  limit 300;
$$;


-- ---------------------------------------------------------------------
-- 9. LIBERAR ANTICIPOS NO PAGADOS (cada 10 minutos, con pg_cron)
-- ---------------------------------------------------------------------
create extension if not exists pg_cron;

create or replace function public.liberar_anticipos_vencidos()
returns void
language sql
security definer
set search_path = public
as $$
  update public.citas
  set estado = 'cancelada',
      liberada_por_sistema = true,   -- así pago-mp sabe que la canceló el sistema, no la doctora
      -- agrega la nota sin borrar las que ya tenía
      notas  = left(coalesce(notas || E'\n', '') || 'Se liberó el horario: no se pagó el anticipo a tiempo.', 500)
  where anticipo > 0
    and not anticipo_pagado
    and estado = 'pendiente'
    and creada_en < now() - interval '30 minutes';

  -- De paso, borramos los intentos por IP de hace más de un día (la tabla no crece sin fin)
  delete from public.intentos where en < now() - interval '1 day';

  -- Y las anotaciones de la lista de espera de días que ya pasaron hace más de 30 días.
  -- Son nombres y teléfonos: no los guardamos más tiempo del necesario (aviso de privacidad).
  delete from public.lista_espera
  where fecha < (now() at time zone 'America/Mexico_City')::date - 30;
$$;

-- Si la cita cambia de estado por cualquier otra razón (la doctora la reabre,
-- la cancela, la confirma, o pago-mp la reactiva), ya NO cuenta como
-- "liberada por el sistema". Así un pago tardío nunca revive una cita que
-- canceló la doctora.
create or replace function public.limpiar_liberada()
returns trigger language plpgsql set search_path = public as $$
begin
  -- El cron cambia estado Y pone la marca en la misma operación: esa sí se respeta
  if new.estado is distinct from old.estado
     and new.liberada_por_sistema is not distinct from old.liberada_por_sistema then
    new.liberada_por_sistema := false;
  end if;
  return new;
end;
$$;
drop trigger if exists al_cambiar_estado on public.citas;
create trigger al_cambiar_estado
  before update on public.citas
  for each row execute function public.limpiar_liberada();

-- Programar (si ya existía, se reemplaza)
select cron.unschedule(jobid) from cron.job where jobname = 'liberar-anticipos';
select cron.schedule('liberar-anticipos', '*/10 * * * *', 'select public.liberar_anticipos_vencidos()');


-- ---------------------------------------------------------------------
-- 10. PERMISOS DE LAS FUNCIONES
--    En Supabase, "public" no basta: anon y authenticated tienen permiso
--    propio, así que se les quita por nombre.
-- ---------------------------------------------------------------------
revoke all on function public.liberar_anticipos_vencidos()       from public, anon, authenticated;
revoke all on function public.quitar_celulares_de_exempleado()   from public, anon, authenticated;
revoke all on function public.proteger_citas()                   from public, anon, authenticated;
revoke all on function public.limpiar_liberada()                 from public, anon, authenticated;
revoke all on function public.proteger_lista_espera()            from public, anon, authenticated;
revoke all on function public.fecha_de_aviso()                   from public, anon, authenticated;
-- La lista de revisiones: solo usuarios con sesión (y adentro revisa que sean personal)
revoke all on function public.pacientes_para_revision()          from public, anon;
grant execute on function public.pacientes_para_revision()       to authenticated;
revoke all on function public.es_personal()                      from public, anon;
grant execute on function public.es_personal()                   to authenticated;
revoke all on function public.horarios_ocupados(date, date)      from public;
grant execute on function public.horarios_ocupados(date, date)   to anon, authenticated;
