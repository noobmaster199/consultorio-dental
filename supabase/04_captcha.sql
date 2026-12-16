-- =====================================================================
-- CAPTCHA: CERRAR LA PUERTA DIRECTA
-- ⚠️ Correr SOLO DESPUÉS de crear la función apartar-cita (Paso 10 de
--    la guía). Si lo corres antes, la página no podrá guardar citas.
--
-- Antes: la página guardaba la cita directo en la tabla.
-- Ahora: la cita pasa por la función apartar-cita, que primero revisa
-- el captcha de Cloudflare. Este archivo quita el permiso directo, así
-- un bot no se puede saltar el captcha.
-- =====================================================================

-- 1. El público ya no puede insertar directo en la tabla
drop policy if exists "publico crea citas" on public.citas;

-- 2. Las reglas que tenía esa política ahora las revisa el "disparador"
--    (porque la función guarda con permisos de servidor, que se saltan RLS
--    pero NO se saltan los disparadores).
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

  -- Reglas que antes estaban en la política "publico crea citas"
  if new.estado <> 'pendiente' or new.notas is not null
     or new.fecha < hoy or new.fecha > hoy + 60 then
    raise exception 'CITA_INVALIDA' using errcode = 'P0001';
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
