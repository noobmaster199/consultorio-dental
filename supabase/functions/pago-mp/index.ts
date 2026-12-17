// =====================================================================
// FUNCIÓN "pago-mp" (Supabase Edge Function)
//
// Mercado Pago llama aquí cuando cambia un pago ("notificación").
// Por seguridad NO le creemos al mensaje: con el número de pago le
// preguntamos directo a Mercado Pago cómo quedó. Solo si está
// "approved" y el monto alcanza, marcamos el anticipo como pagado.
//
// Secreto que necesita: MP_ACCESS_TOKEN (el mismo de apartar-cita)
// ⚠️ Usa la columna liberada_por_sistema: corre 02_reglas.sql (actualizado) ANTES de publicar esta versión.
// =====================================================================
import { createClient } from "npm:@supabase/supabase-js@2.119.2";

type Pago = { status: string; external_reference: string | null; transaction_amount: number; currency_id: string };

type Dependencias = {
  consultarPago: (id: string) => Promise<Pago | null>;
  // liberada_por_sistema: columna de 02_reglas.sql (true = la canceló el cron por no pagar a tiempo)
  buscarCita: (id: number) => Promise<{ id: number; anticipo: number; anticipo_pagado: boolean; estado: string; notas: string | null; liberada_por_sistema?: boolean } | null>;
  // reactivar = true solo si la cita se había liberado por falta de pago
  marcarPagada: (id: number, pagoId: string, reactivar: boolean) => Promise<void>;
};

// Saca el número de pago venga como venga la notificación
export function idDePago(url: URL, cuerpo: Record<string, any> | null): string | null {
  const tipo = cuerpo?.type ?? url.searchParams.get("type") ?? url.searchParams.get("topic");
  if (tipo && tipo !== "payment") return null;
  const id = cuerpo?.data?.id ?? url.searchParams.get("data.id") ?? url.searchParams.get("id");
  return id && /^\d+$/.test(String(id)) ? String(id) : null;
}

export async function manejar(req: Request, dep: Dependencias): Promise<Response> {
  const ok = () => new Response("ok", { status: 200 }); // siempre 200 para que MP no reintente sin fin
  let cuerpo: Record<string, any> | null = null;
  try { cuerpo = await req.json(); } catch { /* a veces viene sin cuerpo */ }

  const pagoId = idDePago(new URL(req.url), cuerpo);
  if (!pagoId) return ok();

  const pago = await dep.consultarPago(pagoId);
  if (!pago || pago.status !== "approved" || !pago.external_reference) return ok();

  const cita = await dep.buscarCita(Number(pago.external_reference));
  if (!cita || cita.anticipo_pagado) return ok();
  // Una cita SIN anticipo no espera ningún pago. Si llega uno con su número, es de otra
  // venta (o alguien jugando con external_reference): lo ignoramos.
  if (!(cita.anticipo > 0)) return ok();
  if (pago.currency_id !== "MXN" || pago.transaction_amount < cita.anticipo) {
    console.error(`Pago ${pagoId} no alcanza: ${pago.transaction_amount} de ${cita.anticipo}`);
    return ok();
  }
  // Si la doctora ya decidió algo (confirmó, canceló, atendió), NO se toca su decisión:
  // solo se marca el pago. Se reactiva únicamente si la liberó el sistema por tardanza.
  // Lo sabemos por la columna liberada_por_sistema, NO por el texto de las notas: antes,
  // si la doctora reabría la cita y luego la cancelaba, la nota vieja "Se liberó el
  // horario" seguía ahí y el pago revivía una cita que ella había cancelado.
  // (La base de datos apaga esa marca sola cada vez que cambia el estado.)
  const laLiberoElSistema = cita.estado === "cancelada" && cita.liberada_por_sistema === true;
  await dep.marcarPagada(cita.id, pagoId, laLiberoElSistema);
  return ok();
}

if (import.meta.main) {
  const token = Deno.env.get("MP_ACCESS_TOKEN")!;
  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  Deno.serve((req) => manejar(req, {
    consultarPago: async (id) => {
      const r = await fetch(`https://api.mercadopago.com/v1/payments/${id}`, {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(8000),   // no esperar para siempre a Mercado Pago
      });
      return r.ok ? await r.json() : null;
    },
    buscarCita: async (id) => {
      const { data } = await db.from("citas").select("id, anticipo, anticipo_pagado, estado, notas, liberada_por_sistema").eq("id", id).maybeSingle();
      return data;
    },
    marcarPagada: async (id, pagoId, reactivar) => {
      if (!reactivar) {
        const { data } = await db.from("citas").select("estado, notas").eq("id", id).maybeSingle();
        const cambios: Record<string, unknown> = { anticipo_pagado: true, pago_id: pagoId };
        // La doctora ya la había cancelado: el dinero llegó y hay que devolverlo
        if (data?.estado === "cancelada") {
          cambios.notas = ((data.notas ? data.notas + "\n" : "") + "Pagó el anticipo pero la cita estaba cancelada: devolver anticipo.").slice(0, 500);
        }
        await db.from("citas").update(cambios).eq("id", id);
        return;
      }
      // Pagó tarde: intentamos regresarla a "pendiente" para que la doctora la vea
      const { error } = await db.from("citas").update({ anticipo_pagado: true, pago_id: pagoId, estado: "pendiente" }).eq("id", id);
      // 23505 = otra persona ya tomó ese horario: guardamos el pago y dejamos nota
      if (error?.code === "23505") {
        const { data } = await db.from("citas").select("notas").eq("id", id).maybeSingle();
        await db.from("citas").update({
          anticipo_pagado: true, pago_id: pagoId,
          notas: ((data?.notas ? data.notas + "\n" : "") + "Pagó el anticipo tarde y el horario ya se ocupó: reagendar o devolver.").slice(0, 500),
        }).eq("id", id);
      } else if (error) console.error("No se pudo marcar el pago:", error);
    },
  }));
}
