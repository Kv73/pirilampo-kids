// Pirilampo Kids: retransmissor de recados entre no máximo 4 aparelhos por sala.
// Não guarda nada: recebe de um aparelho e repassa aos outros conectados na mesma sala.
import { DurableObject } from "cloudflare:workers";

const CODIGO = /^[A-HJ-NP-Z2-9]{8}$/;          // 8 caracteres, sem letras ou números ambíguos
const RECADOS = ["oi", "brincar", "saudade", "noite", "sim", "nao"];
const CORES = ["ambar", "verde", "azul", "rosa"];
const MAX_APARELHOS = 4;
const MAX_VOZ = 400000;                          // ~10 s de áudio em base64, bem abaixo do limite do WebSocket

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const m = url.pathname.match(/^\/sala\/([A-Z0-9]+)$/);
    if (m) {
      if (!CODIGO.test(m[1])) return new Response("sala inválida", { status: 400 });
      if (req.headers.get("Upgrade") !== "websocket") return new Response("use websocket", { status: 426 });
      return env.SALA.get(env.SALA.idFromName(m[1])).fetch(req);
    }
    return env.ASSETS.fetch(req);
  },
};

export class Sala extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    // responde ao "ping" sem acordar o objeto: mantém a conexão viva quase de graça
    this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }

  async fetch(req) {
    if (this.ctx.getWebSockets().length >= MAX_APARELHOS) return new Response("sala cheia", { status: 403 });
    const url = new URL(req.url);
    const nome = (url.searchParams.get("nome") || "amigo").replace(/[^\p{L}\p{N} ]/gu, "").slice(0, 14) || "amigo";
    const cor = CORES.includes(url.searchParams.get("cor")) ? url.searchParams.get("cor") : "ambar";
    const [cliente, servidor] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(servidor);
    servidor.serializeAttachment({ nome, cor });
    const outros = this.ctx.getWebSockets().filter((w) => w !== servidor).map((w) => w.deserializeAttachment());
    servidor.send(JSON.stringify({ t: "quem", lista: outros }));
    this.espalhar(servidor, { t: "entrou", nome, cor });
    return new Response(null, { status: 101, webSocket: cliente });
  }

  webSocketMessage(ws, msg) {
    if (typeof msg !== "string" || msg.length > MAX_VOZ) return;
    let d;
    try { d = JSON.parse(msg); } catch { return; }
    const eu = ws.deserializeAttachment() || { nome: "amigo", cor: "ambar" };
    const sai = { t: d.t, de: eu.nome, cor: eu.cor };
    if (d.t === "piscar") { /* só o sinal */ }
    else if (d.t === "recado") { if (!RECADOS.includes(d.k)) return; sai.k = d.k; }   // só recados prontos, nunca texto livre
    else if (d.t === "voz") {
      if (typeof d.audio !== "string" || !/^data:audio\/[a-z0-9.+-]+(;[^,]*)?;base64,/i.test(d.audio)) return;
      sai.audio = d.audio;
    } else return;
    this.espalhar(ws, sai);
  }

  webSocketClose(ws, code) {
    const eu = ws.deserializeAttachment();
    try { ws.close(code === 1005 ? 1000 : code, "tchau"); } catch {}
    if (eu) this.espalhar(ws, { t: "saiu", nome: eu.nome });
  }

  webSocketError(ws) { this.webSocketClose(ws, 1011); }

  espalhar(de, obj) {
    const s = JSON.stringify(obj);
    for (const w of this.ctx.getWebSockets()) if (w !== de) { try { w.send(s); } catch {} }
  }
}
