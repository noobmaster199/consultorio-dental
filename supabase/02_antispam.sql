-- =====================================================================
-- PROTECCIÓN CONTRA SPAM (correr DESPUÉS de esquema.sql)
-- Cómo usarlo: SQL Editor > pega todo > Run.
--
-- Qué hace: antes de guardar una cita que viene de la página pública,
-- revisa dos reglas. Si no se cumplen, la cita NO se guarda.
--   1. Un número de WhatsApp solo puede tener UNA cita activa a futuro.
--   2. Si en la última hora llegaron demasiadas citas nuevas (señal de
--      que alguien está llenando la agenda), se frena todo un rato.
-- El personal del consultorio (el panel) no tiene estas reglas.
-- =====================================================================

create or replace function public.proteger_citas()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  hoy date := (now() at time zone 'America/Mexico_City')::date;
  limite_por_hora constant int := 12;   -- cámbialo según el tamaño del consultorio
begin
  -- El personal sí puede capturar todas las citas que quiera
  if auth.uid() is not null and public.es_personal() then
    return new;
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

  -- Regla 2: freno si llegan demasiadas en una hora
  if (
    select count(*) from public.citas
    where creada_en > now() - interval '1 hour'
  ) >= limite_por_hora then
    raise exception 'DEMASIADAS_CITAS' using errcode = 'P0001';
  end if;

  return new;
end;
$$;

-- "Disparador": corre la función antes de cada cita nueva
drop trigger if exists antes_de_crear_cita on public.citas;
create trigger antes_de_crear_cita
  before insert on public.citas
  for each row execute function public.proteger_citas();
