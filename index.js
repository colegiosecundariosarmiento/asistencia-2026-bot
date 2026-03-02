require("dotenv").config();
const {
  default: makeWASocket,
  DisconnectReason,
  useMultiFileAuthState,
} = require("@whiskeysockets/baileys");
const pino   = require("pino");
const qr     = require("qrcode-terminal");
const axios  = require("axios");

// ── Config ────────────────────────────────────────────────
const APPS_SCRIPT_URL = process.env.APPS_SCRIPT_URL;

const ARTICULOS = [
  { num: "1",  value: "Artículo. 8° a", label: "Art. 8° a — Enfermedad / Atención de la Salud" },
  { num: "2",  value: "Artículo. 8° b", label: "Art. 8° b — Enfermedad / Atención de la Salud (cont.)" },
  { num: "3",  value: "Artículo 11°",   label: "Art. 11° — Miembro Enfermo del Grupo Familiar" },
  { num: "4",  value: "Artículo 14°",   label: "Art. 14° — Maternidad" },
  { num: "5",  value: "Artículo 17°",   label: "Art. 17° — Razones Particulares" },
  { num: "6",  value: "Artículo 20°",   label: "Art. 20° — Duelo" },
  { num: "7",  value: "Artículo 21°",   label: "Art. 21° — Por Examen" },
  { num: "8",  value: "Artículo 28°",   label: "Art. 28° — Representación Gremial" },
  { num: "9",  value: "Artículo 30°",   label: "Art. 30° — Día Femenino" },
  { num: "10", value: "Artículo 32°",   label: "Art. 32° — Licencia Sin Goce de Haberes" },
  { num: "11", value: "Artículo 33°",   label: "Art. 33° — Desempeñar otro Cargo o Función" },
  { num: "12", value: "Otro",           label: "Otro (describir en justificación)" },
];

const MENU_ARTICULOS =
  "📋 *Seleccione el artículo* respondiendo con el número:\n\n" +
  ARTICULOS.map((a) => `*${a.num}.* ${a.label}`).join("\n") +
  "\n\n_Responda solo con el número._";

// ── Estado de conversación por número ────────────────────
// Pasos: inicio → apellido → nombre → dni → fecha → articulo → justificacion → confirmar
const sesiones = new Map();

function nuevaSesion() {
  return {
    paso:         "inicio",
    apellido:     "",
    nombre:       "",
    dni:          "",
    fecha:        "",
    articulo:     "",
    justificacion: "",
    intentos:     0,
  };
}

// ── Helpers ───────────────────────────────────────────────
function soloLetras(str) {
  return /^[a-záéíóúüñA-ZÁÉÍÓÚÜÑ\s]+$/.test(str.trim());
}

function validarDNI(str) {
  return /^\d{2}\.\d{3}\.\d{3}$/.test(str.trim());
}

function validarFecha(str) {
  // acepta dd/mm/aaaa
  if (!/^\d{2}\/\d{2}\/\d{4}$/.test(str)) return false;
  const [d, m, a] = str.split("/").map(Number);
  const fecha = new Date(a, m - 1, d);
  const hoy   = new Date();
  hoy.setHours(23, 59, 59, 999);
  return fecha <= hoy && m >= 1 && m <= 12 && d >= 1 && d <= 31;
}

function fechaISO(str) {
  // dd/mm/aaaa → aaaa-mm-dd
  const [d, m, a] = str.split("/");
  return `${a}-${m.padStart(2,"0")}-${d.padStart(2,"0")}`;
}

function resumenSesion(s) {
  const art = ARTICULOS.find((a) => a.value === s.articulo);
  return (
    `\n📄 *Resumen de la inasistencia:*\n` +
    `👤 Docente: ${s.apellido}, ${s.nombre}\n` +
    `🪪 DNI: ${s.dni}\n` +
    `📅 Fecha: ${s.fecha}\n` +
    `📋 Artículo: ${art ? art.label : s.articulo}\n` +
    `✏️ Justificación: ${s.justificacion}\n\n` +
    `¿Confirma el registro?\n*1.* ✅ Sí, registrar\n*2.* ❌ Cancelar`
  );
}

// ── Guardar en Google Sheets via Apps Script ──────────────
async function guardarInasistencia(s) {
  if (!APPS_SCRIPT_URL) throw new Error("APPS_SCRIPT_URL no configurada.");
  const payload = {
    origen:        "whatsapp",
    apellido:      s.apellido,
    nombre:        s.nombre,
    dni:           s.dni,
    fecha:         fechaISO(s.fecha),
    articulo:      s.articulo,
    justificacion: s.justificacion,
  };
  const res = await axios.post(APPS_SCRIPT_URL, payload, {
    headers: { "Content-Type": "application/json" },
    timeout: 15000,
  });
  return res.data;
}

// ── Procesador de mensajes ────────────────────────────────
async function procesarMensaje(jid, texto, sock) {
  const msg  = texto.trim();
  const lower = msg.toLowerCase();

  // Comandos globales
  if (["cancelar", "cancel", "salir", "0"].includes(lower)) {
    sesiones.delete(jid);
    return "❌ Registro cancelado. Escribí *hola* cuando quieras iniciar de nuevo.";
  }
  if (["hola", "inicio", "start", "menu", "menú"].includes(lower)) {
    sesiones.set(jid, nuevaSesion());
  }

  if (!sesiones.has(jid)) {
    return (
      `👋 Hola! Soy el bot de *Asistencia 2026*\n` +
      `Colegio Sec. "D. F. Sarmiento"\n\n` +
      `Escribí *hola* para registrar una inasistencia.\n` +
      `En cualquier momento escribí *cancelar* para salir.`
    );
  }

  const s = sesiones.get(jid);
  s.intentos++;

  // ── Máquina de pasos ──────────────────────────────────
  switch (s.paso) {

    case "inicio":
      s.paso = "apellido";
      return `📝 *Registro de Inasistencia*\n\nPaso 1/6 — ¿Cuál es tu *apellido/s*?`;

    case "apellido":
      if (!soloLetras(msg)) return "⚠️ El apellido solo puede contener letras. Intentá de nuevo.";
      s.apellido = msg.trim();
      s.paso = "nombre";
      return `Paso 2/6 — ¿Cuál es tu *nombre/s*?`;

    case "nombre":
      if (!soloLetras(msg)) return "⚠️ El nombre solo puede contener letras. Intentá de nuevo.";
      s.nombre = msg.trim();
      s.paso = "dni";
      return `Paso 3/6 — ¿Cuál es tu *DNI*?\n_Formato: 99.999.999_`;

    case "dni":
      if (!validarDNI(msg)) return "⚠️ Formato incorrecto. Ingresá el DNI como: *20.123.456*";
      s.dni  = msg.trim();
      s.paso = "fecha";
      return `Paso 4/6 — ¿Cuál es la *fecha de la inasistencia*?\n_Formato: DD/MM/AAAA (ej: 01/03/2026)_`;

    case "fecha":
      if (!validarFecha(msg)) return "⚠️ Fecha inválida o futura. Usá el formato *DD/MM/AAAA* y una fecha pasada o de hoy.";
      s.fecha = msg.trim();
      s.paso  = "articulo";
      return `Paso 5/6 — ${MENU_ARTICULOS}`;

    case "articulo": {
      const opcion = ARTICULOS.find((a) => a.num === msg.trim());
      if (!opcion) return `⚠️ Opción inválida. Respondé con un número del *1 al 12*.\n\n${MENU_ARTICULOS}`;
      s.articulo = opcion.value;
      s.paso     = "justificacion";
      const esOtro = opcion.value === "Otro";
      return `Paso 6/6 — ${esOtro ? "⚠️ *Obligatorio:* d" : "D"}escribí brevemente la *justificación* de tu inasistencia.\n_Mínimo 10 caracteres._`;
    }

    case "justificacion":
      if (msg.length < 10) return "⚠️ La justificación debe tener al menos 10 caracteres. Intentá de nuevo.";
      s.justificacion = msg;
      s.paso = "confirmar";
      return resumenSesion(s);

    case "confirmar":
      if (msg === "1") {
        try {
          await guardarInasistencia(s);
          sesiones.delete(jid);
          return (
            `✅ *Inasistencia registrada correctamente.*\n\n` +
            `Docente: ${s.apellido}, ${s.nombre}\n` +
            `Fecha: ${s.fecha}\n` +
            `Artículo: ${s.articulo}\n\n` +
            `_Podés consultar el registro en el sistema de Asistencia 2026._`
          );
        } catch (err) {
          return `❌ Error al guardar: ${err.message}\nIntentá nuevamente o contactá al administrador.`;
        }
      } else if (msg === "2") {
        sesiones.delete(jid);
        return "❌ Registro cancelado. Escribí *hola* para iniciar de nuevo.";
      } else {
        return "Respondé *1* para confirmar o *2* para cancelar.";
      }

    default:
      sesiones.delete(jid);
      return "Ocurrió un error. Escribí *hola* para comenzar de nuevo.";
  }
}

// ── Conexión WhatsApp ─────────────────────────────────────
async function conectar() {
  const { state, saveCreds } = await useMultiFileAuthState("auth_info");

  const sock = makeWASocket({
    auth:   state,
    logger: pino({ level: "silent" }),
    printQRInTerminal: false,
  });

  sock.ev.on("connection.update", ({ connection, lastDisconnect, qr: qrCode }) => {
    if (qrCode) {
      console.log("\n📱 Escaneá este QR con WhatsApp:\n");
      qr.generate(qrCode, { small: true });
      console.log("\n(Menu WhatsApp → Dispositivos vinculados → Vincular dispositivo)\n");
    }
    if (connection === "close") {
      const code = lastDisconnect?.error?.output?.statusCode;
      const reconectar = code !== DisconnectReason.loggedOut;
      console.log("Conexión cerrada. Reconectando:", reconectar);
      if (reconectar) conectar();
      else console.log("Sesión cerrada. Eliminá la carpeta auth_info y reiniciá.");
    }
    if (connection === "open") {
      console.log("✅ Bot conectado a WhatsApp correctamente.");
    }
  });

  sock.ev.on("creds.update", saveCreds);

  sock.ev.on("messages.upsert", async ({ messages }) => {
    for (const m of messages) {
      if (!m.message || m.key.fromMe) continue;

      const jid    = m.key.remoteJid;
      const isGrupo = jid.endsWith("@g.us");
      if (isGrupo) continue; // solo chats privados

      const texto =
        m.message.conversation ||
        m.message.extendedTextMessage?.text ||
        "";

      if (!texto) continue;

      try {
        const respuesta = await procesarMensaje(jid, texto, sock);
        await sock.sendMessage(jid, { text: respuesta });
      } catch (err) {
        console.error("Error procesando mensaje:", err);
        await sock.sendMessage(jid, {
          text: "❌ Error interno del bot. Intentá de nuevo.",
        });
      }
    }
  });
}

conectar();
