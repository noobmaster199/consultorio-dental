-- =====================================================================
-- CERRAR LA PUERTA DIRECTA (para que el captcha sirva de verdad)
-- ⚠️ Correr SOLO DESPUÉS de crear la función apartar-cita (Paso 10).
--    Si lo corres antes, la página no podrá guardar citas.
--
-- Antes: la página guardaba la cita directo en la tabla.
-- Ahora: la cita pasa por la función apartar-cita, que revisa el
-- captcha. Este archivo quita el permiso directo, así un bot no se
-- puede saltar el captcha. Las reglas de la cita (horario, límites,
-- etc.) las sigue revisando el disparador de 02_reglas.sql.
-- Lo mismo con la lista de espera: con captcha, pasa por apartar-cita.
-- =====================================================================
drop policy if exists "publico crea citas" on public.citas;

-- La lista de espera solo existe si ya corriste el 02_reglas.sql nuevo
-- (por eso se revisa antes: "drop policy" truena si la tabla no existe).
do $$
begin
  if to_regclass('public.lista_espera') is not null then
    drop policy if exists "publico se anota en espera" on public.lista_espera;
  end if;
end $$;
