// Função "notas-push" do Supabase: envia os lembretes do app Notas como notificação (Web Push).
//
// GET  ?origin=...      -> devolve a chave pública (cria o par de chaves VAPID na primeira vez)
// POST {}               -> envia os lembretes que venceram (chamado a cada minuto pelo agendador)
// POST {test: endpoint} -> envia uma notificação de teste para esse aparelho
//
// Publique com o nome "notas-push" e desligue "Verify JWT" nos ajustes da função.
import webpush from 'npm:web-push@3.6.7';
import { createClient } from 'npm:@supabase/supabase-js@2';

const sb = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

type Keys = { public_key: string; private_key: string; subject: string | null };

async function getKeys(): Promise<Keys> {
  const { data } = await sb.from('notas_push_keys').select('public_key, private_key, subject').eq('id', 1).maybeSingle();
  if (data) return data as Keys;
  const k = webpush.generateVAPIDKeys();
  const row = { id: 1, public_key: k.publicKey, private_key: k.privateKey, subject: null };
  const { error } = await sb.from('notas_push_keys').insert(row);
  if (error) {
    // outra chamada criou ao mesmo tempo
    const { data: again } = await sb.from('notas_push_keys').select('public_key, private_key, subject').eq('id', 1).single();
    return again as Keys;
  }
  return row;
}

async function send(keys: Keys, sub: { endpoint: string; keys: unknown }, payload: unknown) {
  webpush.setVapidDetails(keys.subject || 'mailto:notas@example.com', keys.public_key, keys.private_key);
  try {
    await webpush.sendNotification(sub as webpush.PushSubscription, JSON.stringify(payload), { TTL: 6 * 3600, urgency: 'high' });
    return true;
  } catch (e) {
    const code = (e as { statusCode?: number }).statusCode;
    // aparelho saiu ou a inscrição expirou: remove
    if (code === 404 || code === 410) await sb.from('notas_push_subs').delete().eq('endpoint', sub.endpoint);
    console.error('push falhou', code, (e as Error).message);
    return false;
  }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  try {
    const keys = await getKeys();

    if (req.method === 'GET') {
      // usa o endereço do app como "assunto" exigido pela Apple
      const origin = new URL(req.url).searchParams.get('origin') || '';
      if (!keys.subject && /^https:\/\//.test(origin)) {
        await sb.from('notas_push_keys').update({ subject: origin }).eq('id', 1);
      }
      return json({ publicKey: keys.public_key });
    }

    const body = await req.json().catch(() => ({}));

    if (body.test) {
      const { data: sub } = await sb.from('notas_push_subs').select('endpoint, keys').eq('endpoint', body.test).maybeSingle();
      if (!sub) return json({ ok: false, error: 'aparelho não inscrito' }, 404);
      const ok = await send(keys, sub, { title: 'Notificações funcionando ✅', body: 'Seus lembretes vão chegar aqui.', url: './' });
      return json({ ok }, ok ? 200 : 502);
    }

    // lembretes vencidos
    const { data: due, error } = await sb.from('notas_reminders')
      .select('user_id, id, page_id, title, body, at')
      .eq('sent', false).lte('at', new Date().toISOString()).order('at').limit(300);
    if (error) throw error;

    let sent = 0;
    const subsCache = new Map<string, { endpoint: string; keys: unknown }[]>();
    for (const r of due ?? []) {
      if (!subsCache.has(r.user_id)) {
        const { data: subs } = await sb.from('notas_push_subs').select('endpoint, keys').eq('user_id', r.user_id);
        subsCache.set(r.user_id, subs ?? []);
      }
      const payload = { title: r.title || 'Lembrete', body: r.body || '', tag: r.id, url: './#' + (r.page_id || '') + ':' + r.id };
      for (const s of subsCache.get(r.user_id)!) if (await send(keys, s, payload)) sent++;
      await sb.from('notas_reminders').update({ sent: true }).eq('user_id', r.user_id).eq('id', r.id);
    }
    return json({ due: due?.length ?? 0, sent });
  } catch (e) {
    console.error(e);
    return json({ error: String((e as Error).message || e) }, 500);
  }
});
