"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

// Exercita os handlers reais sem credenciais, rede ou escrita no Firebase.
// A integração real com FCM/Android depende de implantação autorizada.
function harness() {
  class Timestamp {
    constructor(value) { this.value = value; }
    toMillis() { return this.value; }
    static now() { return new Timestamp(Date.now()); }
    static fromMillis(value) { return new Timestamp(value); }
  }
  class HttpsError extends Error {
    constructor(code, message) { super(message); this.code = code; }
  }
  const records = new Map();
  const sends = [];
  let sendFailure = false;
  let failAccountDelete = false;
  const authUsers = new Map([
    ["driver@example.invalid", { uid: "driver-uid", email: "driver@example.invalid" }],
    ["admin@example.invalid", { uid: "admin-uid", email: "admin@example.invalid" }],
    ["second-admin@example.invalid", { uid: "second-admin-uid", email: "second-admin@example.invalid" }],
  ]);
  const authOperations = [];
  function snapshot(ref) {
    const data = records.get(ref.path);
    return { ref, id: ref.id, exists: records.has(ref.path), data: () => data };
  }
  function apply(old, update) {
    const data = { ...old };
    for (const [key, value] of Object.entries(update)) {
      data[key] = value?._op === "union" ? [...(data[key] || []), ...value.values]
        : value?._op === "increment" ? (data[key] || 0) + value.value
        : value;
    }
    return data;
  }
  function docRef(docPath) {
    const ref = {
      path: docPath, id: docPath.split("/").at(-1),
      get: async () => snapshot(ref),
      set: async data => records.set(docPath, apply({}, data)),
      update: async data => {
        if (!records.has(docPath)) throw new Error("missing document");
        records.set(docPath, apply(records.get(docPath), data));
      },
      delete: async () => records.delete(docPath),
    };
    return ref;
  }
  function collection(name, filters = [], ordering, max = Infinity, group = false, after) {
    return {
      doc: id => docRef(`${name}/${id}`),
      where: (key, op, value) => collection(name, [...filters, [key, op, value]], ordering, max, group, after),
      orderBy: key => collection(name, filters, key, max, group, after),
      limit: n => collection(name, filters, ordering, n, group, after),
      startAfter: doc => collection(name, filters, ordering, max, group, doc),
      get: async () => {
        let docs = [...records.keys()].filter(p => group
          ? p.split("/").at(-2) === name
          : p.startsWith(`${name}/`) &&
            p.split("/").length === name.split("/").length + 1)
          .map(p => snapshot(docRef(p))).filter(d => filters.every(([key, op, value]) => {
            const actual = d.data()[key];
            const numeric = v => v?.toMillis ? v.toMillis() : v;
            if (op === "==") return actual === value;
            if (op === "<") return numeric(actual) < numeric(value);
            return numeric(actual) <= numeric(value);
          }));
        if (ordering) docs.sort((a, b) => a.data()[ordering].toMillis() - b.data()[ordering].toMillis() ||
          a.ref.path.localeCompare(b.ref.path));
        if (after) docs = docs.filter(doc => doc.data()[ordering].toMillis() > after.data()[ordering].toMillis() ||
          (doc.data()[ordering].toMillis() === after.data()[ordering].toMillis() &&
            doc.ref.path.localeCompare(after.ref.path) > 0));
        docs = docs.slice(0, max);
        return { docs, empty: !docs.length };
      },
    };
  }
  let serial = Promise.resolve();
  const db = {
    collection,
    collectionGroup: name => collection(name, [], undefined, Infinity, true),
    batch() {
      const writes = [];
      return {
        delete: ref => writes.push(() => records.delete(ref.path)),
        set: (ref, data) => writes.push(() => records.set(ref.path, apply({}, data))),
        commit: async () => { for (const write of writes) write(); },
      };
    },
    runTransaction(fn) {
      const result = serial.then(async () => {
        const writes = [];
        const tx = {
          get: async ref => ref.get(),
          set: (ref, data) => writes.push(() => records.set(ref.path, apply({}, data))),
          create: (ref, data) => {
            if (records.has(ref.path)) throw new Error("already exists");
            writes.push(() => records.set(ref.path, apply({}, data)));
          },
          update: (ref, data) => {
            if (!records.has(ref.path)) throw new Error("missing document");
            writes.push(() => records.set(ref.path, apply(records.get(ref.path), data)));
          },
          delete: ref => writes.push(() => records.delete(ref.path)),
        };
        const response = await fn(tx);
        for (const write of writes) write();
        return response;
      });
      serial = result.catch(() => {});
      return result;
    },
  };
  const FieldValue = {
    serverTimestamp: () => Timestamp.now(),
    arrayUnion: (...values) => ({ _op: "union", values }),
    increment: value => ({ _op: "increment", value }),
  };
  const authApi = {
    getUserByEmail: async email => {
      const user = authUsers.get(email);
      if (!user) throw Object.assign(new Error("missing account"), { code: "auth/user-not-found" });
      return user;
    },
    updateUser: async (uid, data) => authOperations.push({ action: "update", uid, data }),
    revokeRefreshTokens: async uid => authOperations.push({ action: "revoke", uid }),
    deleteUser: async uid => {
      authOperations.push({ action: "delete", uid });
      if (failAccountDelete) throw new Error("auth delete failed");
      for (const [email, user] of authUsers) {
        if (user.uid === uid) authUsers.delete(email);
      }
    },
  };
  const modules = {
    "node:crypto": crypto,
    "firebase-admin/app": { initializeApp() {} },
    "firebase-admin/auth": { getAuth: () => authApi },
    "firebase-admin/firestore": { getFirestore: () => db, Timestamp, FieldValue },
    "firebase-admin/messaging": { getMessaging: () => ({
      send: async payload => {
        sends.push(payload);
        if (sendFailure) throw Object.assign(new Error("offline"), { code: "unavailable" });
        return "mock-message-id";
      },
      sendEachForMulticast: async payload => {
        sends.push(payload);
        if (sendFailure) throw Object.assign(new Error("offline"), { code: "unavailable" });
        return { responses: payload.tokens.map(() => ({ success: true })) };
      },
    }) },
    "firebase-functions/v2/https": { onCall: (_, fn) => fn, HttpsError },
    "firebase-functions/v2/firestore": {
      onDocumentWritten: (_, fn) => fn, onDocumentCreated: (_, fn) => fn,
    },
    "firebase-functions/v2/scheduler": {
      onSchedule: (options, fn) => Object.assign(fn, { options }),
    },
    "./rules": require("../src/rules"),
  };
  const exports = {};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../src/index.js"), "utf8"), {
    require: name => {
      if (!(name in modules)) throw new Error(`Unexpected module ${name}`);
      return modules[name];
    },
    exports, Buffer, console: { error() {}, log() {} },
  });
  const now = Date.now();
  records.set("usuarios/op@example.invalid", { tipo: "operador", permissoes: { financeiro_administrar: true } });
  records.set("usuarios/driver@example.invalid", { tipo: "entregador" });
  records.set("usuarios/admin-uid", { email: "admin@example.invalid", tipo: "admin" });
  records.set("usuarios/second-admin-uid", { email: "second-admin@example.invalid", tipo: "admin" });
  records.set("transportadoras/c1", { nome: "Ativa", ativo: true });
  records.set("controle_codigos/p1", { ocorrenciaId: "o1", ocorrenciaAberta: true, status: "ENTREGUE" });
  records.set("ocorrencias/o1", {
    usuario: "driver@example.invalid", codigo: "123", packageDocumentId: "p1",
    status: "OCORRENCIA", criadoEm: Timestamp.fromMillis(now - 25 * 3600000),
    prazoInicio: Timestamp.fromMillis(now - 25 * 3600000),
    prazo: Timestamp.fromMillis(now - 3600000), cicloPrazo: 1,
  });
  const auth = { uid: "op", token: { email: "op@example.invalid" } };
  const request = data => ({ auth, data: { occurrenceId: "o1", ...data } });
  const loss = () => request({
    action: "extravio", amount: 123.45, debitDate: now, carrierId: "c1", notes: "Conferido",
  });
  const noticeEvent = ref => ({ data: { after: { exists: true, ref } } });
  return {
    api: exports, records, sends, Timestamp, request, loss, db, noticeEvent,
    failSend: value => { sendFailure = value; },
    failAccountDelete: value => { failAccountDelete = value; },
    authOperations,
  };
}

test("agendador antigo preserva filtros, tópico público e marcação de envio", async () => {
  const h = harness();
  const data = { ativo: true, enviado: false, dataEnvio: h.Timestamp.fromMillis(Date.now() - 1000),
    todos: true, titulo: "Aviso", mensagem: "Mensagem" };
  h.records.set("notificacoes/due", data);
  h.records.set("notificacoes/inactive", { ...data, ativo: false });
  h.records.set("notificacoes/sent", { ...data, enviado: true });
  h.records.set("notificacoes/future", { ...data, dataEnvio: h.Timestamp.fromMillis(Date.now() + 60000) });
  await h.api.enviarNotificacoesAgendadas();
  assert.equal(h.sends.length, 1);
  assert.equal(h.sends[0].topic, "comunicados");
  assert.equal(h.sends[0].notification.title, "Aviso");
  assert.equal(h.records.get("notificacoes/due").enviado, true);
  assert.ok(h.records.get("notificacoes/due").enviadoEm);
  assert.equal(h.records.get("notificacoes/future").enviado, false);
  await h.api.enviarNotificacoesAgendadas();
  assert.equal(h.sends.length, 1);
});

test("agendador antigo preserva tópico individual e não marca falhas como enviadas", async () => {
  const h = harness();
  h.records.set("notificacoes/individual", {
    ativo: true, enviado: false, dataEnvio: h.Timestamp.fromMillis(Date.now() - 1000),
    todos: false, usuario: "topico_legado",
  });
  h.failSend(true);
  await h.api.enviarNotificacoesAgendadas();
  assert.equal(h.records.get("notificacoes/individual").enviado, false);
  h.failSend(false);
  await h.api.enviarNotificacoesAgendadas();
  assert.equal(h.sends.at(-1).topic, "topico_legado");
  assert.equal(h.sends.at(-1).notification.title, "Notificação");
  assert.equal(h.records.get("notificacoes/individual").enviado, true);
});

test("limpeza remove apenas notificações automáticas enviadas há mais de 48 horas", async () => {
  const h = harness();
  assert.equal(h.api.limparNotificacoesEnviadasAntigas.options.schedule, "0 1 * * *");
  assert.equal(h.api.limparNotificacoesEnviadasAntigas.options.timeZone, "America/Sao_Paulo");
  const now = Date.now();
  h.records.set("notificacoes/antiga_enviada", {
    enviado: true,
    enviadoEm: h.Timestamp.fromMillis(now - 49 * 60 * 60 * 1000),
  });
  h.records.set("notificacoes/recente_enviada", {
    enviado: true,
    enviadoEm: h.Timestamp.fromMillis(now - 47 * 60 * 60 * 1000),
  });
  h.records.set("notificacoes/antiga_pendente", {
    enviado: false,
    enviadoEm: h.Timestamp.fromMillis(now - 60 * 60 * 60 * 1000),
  });
  h.records.set("notificacoes/sem_confirmacao", { enviado: true });

  const result = await h.api.limparNotificacoesEnviadasAntigas();

  assert.equal(result.deleted, 1);
  assert.equal(h.records.has("notificacoes/antiga_enviada"), false);
  assert.equal(h.records.has("notificacoes/recente_enviada"), true);
  assert.equal(h.records.has("notificacoes/antiga_pendente"), true);
  assert.equal(h.records.has("notificacoes/sem_confirmacao"), true);
});

test("extravio grava um único débito e resolve os documentos atomicamente mesmo com duplo clique", async () => {
  const h = harness();
  await Promise.all([h.api.actOnOccurrence(h.loss()), h.api.actOnOccurrence(h.loss())]);
  const gains = [...h.records].filter(([p]) => p.startsWith("ganhos/"));
  assert.equal(gains.length, 1);
  assert.equal(gains[0][1].valor, 123.45);
  assert.equal(gains[0][1].tipo, "debito");
  assert.equal(gains[0][1].usuario, "driver@example.invalid");
  assert.equal(gains[0][1].transportadoraId, "c1");
  assert.equal(h.records.get("ocorrencias/o1").resultado, "EXTRAVIO");
  assert.equal(h.records.get("ocorrencias/o1").status, "RESOLVIDA");
  assert.equal(h.records.get("controle_codigos/p1").ocorrenciaAberta, false);
  assert.equal(h.records.get("controle_codigos/p1").status, "ENTREGUE");
});
test("sem permissão financeira não há encerramento parcial nem débito", async () => {
  const h = harness();
  h.records.get("usuarios/op@example.invalid").permissoes = {};
  await assert.rejects(h.api.actOnOccurrence(h.loss()), /financeiras/);
  assert.equal(h.records.get("ocorrencias/o1").status, "OCORRENCIA");
  assert.equal(h.records.get("controle_codigos/p1").ocorrenciaAberta, true);
  assert.equal([...h.records.keys()].some(p => p.startsWith("ganhos/")), false);
});
test("transportadora inativa ou vínculo de pacote alterado não gera débito", async () => {
  for (const change of [
    h => { h.records.get("transportadoras/c1").ativo = false; },
    h => { h.records.get("controle_codigos/p1").ocorrenciaId = "outra"; },
  ]) {
    const h = harness(); change(h);
    await assert.rejects(h.api.actOnOccurrence(h.loss()));
    assert.equal(h.records.get("ocorrencias/o1").status, "OCORRENCIA");
    assert.equal([...h.records.keys()].some(p => p.startsWith("ganhos/")), false);
  }
});
test("débito por extravio pode encerrar ocorrência aberta ou em análise após confirmação", async () => {
  for (const change of [
    h => { h.records.get("ocorrencias/o1").prazo = h.Timestamp.fromMillis(Date.now() + 3600000); },
    h => { h.records.get("ocorrencias/o1").status = "ANALISE"; },
  ]) {
    const h = harness();
    change(h);
    await h.api.actOnOccurrence(h.loss());
    assert.equal(h.records.get("ocorrencias/o1").status, "RESOLVIDA");
    assert.equal(h.records.get("ocorrencias/o1").resultado, "EXTRAVIO");
    assert.equal([...h.records.keys()].filter(p => p.startsWith("ganhos/")).length, 1);
  }
});
test("reabertura por operador sem financeiro inicia novo ciclo, sem desconto", async () => {
  const h = harness();
  h.records.get("usuarios/op@example.invalid").permissoes = {};
  await h.api.actOnOccurrence(h.request({ action: "reabrir", dueAt: Date.now() + 48 * 3600000 }));
  const occurrence = h.records.get("ocorrencias/o1");
  assert.equal(occurrence.cicloPrazo, 2);
  assert.equal(occurrence.status, "OCORRENCIA");
  assert.equal(occurrence.aviso70Pendente, true);
  assert.equal(occurrence.avisoVencidoPendente, true);
  assert.equal(occurrence.historicoPrazos.length, 1);
  assert.equal([...h.records.keys()].some(p => p.startsWith("ganhos/")), false);
});
test("reabertura de ocorrência em análise volta para aberta e atualiza o pacote", async () => {
  const h = harness();
  h.records.get("ocorrencias/o1").status = "ANALISE";
  h.records.get("controle_codigos/p1").ocorrenciaAberta = false;
  h.records.get("controle_codigos/p1").statusOcorrencia = "ANALISE";

  await h.api.actOnOccurrence(
    h.request({ action: "reabrir", dueAt: Date.now() + 48 * 3600000 }),
  );

  const occurrence = h.records.get("ocorrencias/o1");
  const packageData = h.records.get("controle_codigos/p1");
  assert.equal(occurrence.status, "OCORRENCIA");
  assert.equal(occurrence.cicloPrazo, 2);
  assert.equal(packageData.ocorrenciaAberta, true);
  assert.equal(packageData.statusOcorrencia, "OCORRENCIA");
  assert.equal(packageData.historico[0].status, "OCORRENCIA_REABERTA");
  assert.equal([...h.records.keys()].some(p => p.startsWith("ganhos/")), false);
});
test("não permite renovar prazo de ocorrência ainda dentro do prazo", async () => {
  const h = harness();
  h.records.get("ocorrencias/o1").prazo =
    h.Timestamp.fromMillis(Date.now() + 3600000);

  await assert.rejects(
    h.api.actOnOccurrence(
      h.request({ action: "reabrir", dueAt: Date.now() + 48 * 3600000 }),
    ),
    /vencida/,
  );
});
test("abertura é enfileirada uma única vez por ciclo; alerta vai só ao responsável", async () => {
  const h = harness();
  const ref = h.db.collection("ocorrencias").doc("o1");
  await h.api.prepareOccurrenceAlertsV3(h.noticeEvent(ref));
  await h.api.prepareOccurrenceAlertsV3(h.noticeEvent(ref));
  const events = [...h.records.keys()].filter(p => p.startsWith("ocorrencia_notificacoes/"));
  assert.equal(events.length, 1);
  h.records.set("ocorrencia_dispositivos/d1", { usuario: "driver@example.invalid", token: "driver-token", tokenId: "t1" });
  h.records.set("ocorrencia_dispositivos/d2", { usuario: "other@example.invalid", token: "other-token", tokenId: "t2" });
  const eventRef = h.db.collection("ocorrencia_notificacoes").doc(events[0].split("/")[1]);
  await h.api.sendOccurrenceAlertV3({ data: { ref: eventRef } });
  await h.api.sendOccurrenceAlertV3({ data: { ref: eventRef } });
  assert.equal(h.sends.length, 1);
  assert.equal(h.sends[0].topic, `ocorrencias_${Buffer.from("driver-uid").toString("hex")}`);
  assert.equal(h.sends[0].data.tipo, "comunicado_ocorrencia");
  assert.equal(h.sends[0].notification.body.includes("123"), false);
  const inbox = [...h.records].filter(([key]) => key.startsWith("usuarios/driver@example.invalid/comunicados/"));
  assert.equal(inbox.length, 1);
  assert.equal(inbox[0][1].mensagem.includes("123"), true);
  assert.equal(inbox[0][1].enviado, true);
  assert.equal([...h.records.keys()].some(key => key.startsWith("comunicados/")), false);
});
test("70% e vencimento geram avisos individuais sem desconto automático", async () => {
  const h = harness();
  await h.api.prepareOccurrenceAlertsV3(h.noticeEvent(h.db.collection("ocorrencias").doc("o1")));
  await h.api.checkOccurrenceDeadlinesV2();
  await h.api.checkOccurrenceDeadlinesV2();
  const notices = [...h.records].filter(([key]) => key.startsWith("ocorrencia_notificacoes/")).map(([, data]) => data);
  assert.equal(notices.filter(d => d.kind === "prazo70").length, 1);
  assert.equal(notices.filter(d => d.kind === "vencida").length, 1);
  const inbox = [...h.records].filter(([key]) =>
    key.startsWith("usuarios/driver@example.invalid/comunicados/")).map(([, value]) => value);
  assert.deepEqual(inbox.map(value => value.kind).sort(), ["abertura", "prazo70", "vencida"]);
  assert.equal(h.sends.length, 3);
  assert.equal(h.records.get("ocorrencias/o1").status, "OCORRENCIA");
  assert.equal([...h.records.keys()].some(p => p.startsWith("ganhos/")), false);
});
test("o aviso de vencimento só é enfileirado depois do prazo e uma vez por ciclo", async () => {
  const h = harness();
  const occurrenceRef = h.db.collection("ocorrencias").doc("o1");
  const occurrence = h.records.get("ocorrencias/o1");
  occurrence.prazo = h.Timestamp.fromMillis(Date.now() + 3600000);
  occurrence.avisoVencidoPendente = true;
  await h.api.prepareOccurrenceAlertsV3(h.noticeEvent(occurrenceRef));
  await h.api.checkOccurrenceDeadlinesV2();
  assert.equal([...h.records.values()].filter(d => d.kind === "vencida").length, 0);

  h.records.set("ocorrencias/o1", {
    ...h.records.get("ocorrencias/o1"),
    prazo: h.Timestamp.fromMillis(Date.now() - 1000),
  });
  await h.api.checkOccurrenceDeadlinesV2();
  await h.api.checkOccurrenceDeadlinesV2();
  assert.equal([...h.records].filter(([key, data]) => key.startsWith("ocorrencia_notificacoes/") && data.kind === "vencida").length, 1);
  assert.equal(h.records.get("ocorrencias/o1").status, "OCORRENCIA");
  assert.equal([...h.records.keys()].some(p => p.startsWith("ganhos/")), false);
});
test("alerta pendente é cancelado se o entregador já enviou para análise", async () => {
  const h = harness();
  await h.api.prepareOccurrenceAlertsV3(h.noticeEvent(h.db.collection("ocorrencias").doc("o1")));
  const eventPath = [...h.records.keys()].find(p => p.startsWith("ocorrencia_notificacoes/"));
  h.records.get("ocorrencias/o1").status = "ANALISE";
  await h.api.sendOccurrenceAlertV3({ data: { ref: h.db.collection("ocorrencia_notificacoes").doc(eventPath.split("/")[1]) } });
  assert.equal(h.records.get(eventPath).estado, "CANCELADO");
  assert.equal(h.sends.length, 0);
});
test("registro de dispositivo ignora usuário indicado pelo cliente e usa autenticação", async () => {
  const h = harness();
  const auth = { uid: "driver", token: { email: "driver@example.invalid" } };
  await h.api.registerOccurrenceDevice({ auth, data: { installation: "a", token: "one", usuario: "other@example.invalid" } });
  const entry = [...h.records].find(([p]) => p.startsWith("ocorrencia_dispositivos/"));
  assert.equal(entry[1].usuario, "driver@example.invalid");
  await h.api.unregisterOccurrenceDevice({ auth: { uid: "other", token: { email: "other@example.invalid" } }, data: { installation: "a" } });
  assert.ok(h.records.has(entry[0]));
  await h.api.unregisterOccurrenceDevice({ auth, data: { installation: "a" } });
  assert.equal(h.records.has(entry[0]), false);
});

test("administrador troca a senha do usuário e revoga sessões sem alterar a própria conta", async () => {
  const h = harness();
  await h.api.adminChangeUserPassword({
    auth: { uid: "admin-uid", token: { email: "admin@example.invalid" } },
    data: {
      email: "driver@example.invalid",
      documentId: "driver@example.invalid",
      password: "novaSenha123",
    },
  });
  assert.deepEqual(h.authOperations.map(operation => operation.action), ["update", "revoke"]);
  assert.equal(h.authOperations[0].uid, "driver-uid");
  assert.equal(h.authOperations[0].data.password, "novaSenha123");
  assert.equal(h.records.has("usuarios/driver@example.invalid"), true);
});

test("somente admin pode alterar senha e senha curta é rejeitada", async () => {
  const h = harness();
  const request = {
    auth: { uid: "op", token: { email: "op@example.invalid" } },
    data: { email: "driver@example.invalid", password: "curta" },
  };
  await assert.rejects(h.api.adminChangeUserPassword(request), /Somente administradores/);

  request.auth = { uid: "admin-uid", token: { email: "admin@example.invalid" } };
  await assert.rejects(h.api.adminChangeUserPassword(request), /6 e 128 caracteres/);
  assert.equal(h.authOperations.length, 0);
});

test("exclusão remove login e cadastro do usuário, mas preserva o histórico de pacotes", async () => {
  const h = harness();
  h.records.set("pacotes/p1", { codigo: "123", usuario: "driver@example.invalid" });
  const result = await h.api.adminDeleteUserAccount({
    auth: { uid: "admin-uid", token: { email: "admin@example.invalid" } },
    data: { email: "driver@example.invalid", documentId: "driver@example.invalid" },
  });
  assert.equal(result.deletedAuthAccount, true);
  assert.equal(result.deletedProfiles, 1);
  assert.equal(h.records.has("usuarios/driver@example.invalid"), false);
  assert.equal(h.records.has("pacotes/p1"), true);
  assert.deepEqual(h.authOperations.map(operation => operation.action), ["delete"]);
});

test("exclusão protege a própria conta e pode apagar admin quando outro admin permanece", async () => {
  const h = harness();
  await assert.rejects(h.api.adminDeleteUserAccount({
    auth: { uid: "admin-uid", token: { email: "admin@example.invalid" } },
    data: { email: "admin@example.invalid", documentId: "admin-uid" },
  }), /própria conta/);

  await h.api.adminDeleteUserAccount({
    auth: { uid: "second-admin-uid", token: { email: "second-admin@example.invalid" } },
    data: { email: "admin@example.invalid", documentId: "admin-uid" },
  });
  assert.equal(h.records.has("usuarios/admin-uid"), false);
  assert.equal(h.records.has("usuarios/second-admin-uid"), true);
});

test("se a exclusão no Authentication falhar, o cadastro do Firestore é restaurado", async () => {
  const h = harness();
  h.failAccountDelete(true);
  await assert.rejects(h.api.adminDeleteUserAccount({
    auth: { uid: "admin-uid", token: { email: "admin@example.invalid" } },
    data: { email: "driver@example.invalid", documentId: "driver@example.invalid" },
  }), /cadastro foi restaurado/);
  assert.equal(h.records.has("usuarios/driver@example.invalid"), true);
});

test("falha de envio pode ser recuperada pelo agendador sem aplicar desconto", async () => {
  const h = harness();
  await h.api.prepareOccurrenceAlertsV3(h.noticeEvent(h.db.collection("ocorrencias").doc("o1")));
  const eventPath = [...h.records.keys()].find(p => p.startsWith("ocorrencia_notificacoes/"));
  h.records.set("ocorrencia_dispositivos/d1", {
    usuario: "driver@example.invalid", token: "driver-token", tokenId: "t1",
  });
  h.failSend(true);
  await assert.rejects(h.api.sendOccurrenceAlertV3({
    data: { ref: h.db.collection("ocorrencia_notificacoes").doc(eventPath.split("/")[1]) },
  }));
  assert.equal(h.records.get(eventPath).estado, "PROCESSANDO");
  h.records.get(eventPath).proximaTentativa = h.Timestamp.fromMillis(0);
  h.failSend(false);
  await h.api.checkOccurrenceDeadlinesV2();
  assert.equal(h.records.get(eventPath).estado, "ENVIADO");
  assert.equal([...h.records.keys()].some(p => p.startsWith("ganhos/")), false);
});

test("comunicado aparece sem cadastro de dispositivo e não usa tópico público", async () => {
  const h = harness();
  const ref = h.db.collection("ocorrencias").doc("o1");
  await h.api.prepareOccurrenceAlertsV3(h.noticeEvent(ref));
  const eventPath = [...h.records.keys()].find(p => p.startsWith("ocorrencia_notificacoes/"));
  h.failSend(true);
  const send = () => h.api.sendOccurrenceAlertV3({
    data: { ref: h.db.collection("ocorrencia_notificacoes").doc(eventPath.split("/")[1]) },
  });
  await assert.rejects(send());
  const inboxKeys = [...h.records.keys()].filter(p => p.startsWith("usuarios/driver@example.invalid/comunicados/"));
  assert.equal(inboxKeys.length, 1);
  assert.equal(h.records.get(inboxKeys[0]).enviado, false);
  assert.equal(h.records.get(inboxKeys[0]).ativo, true);
  h.records.get(eventPath).proximaTentativa = h.Timestamp.fromMillis(0);
  h.failSend(false);
  await send();
  assert.equal(h.records.get(inboxKeys[0]).enviado, true);
  assert.equal([...h.records.keys()].filter(p => p.includes("/comunicados/")).length, 1);
  assert.equal(h.sends.some(payload => payload.topic === "comunicados"), false);
});

test("limpeza retira comunicados públicos e individuais, preserva pendentes, futuros e ocorrências", async () => {
  const h = harness();
  const old = h.Timestamp.fromMillis(Date.now() - 49 * 3600000);
  const recent = h.Timestamp.fromMillis(Date.now() - 47 * 3600000);
  const sent = { ativo: true, agendado: false, data: old, enviado: true };
  h.records.set("comunicados/publicado", sent);
  h.records.set("usuarios/driver@example.invalid/comunicados/abertura", sent);
  h.records.set("usuarios/other@example.invalid/comunicados/vencida", sent);
  h.records.set("comunicados/recente", { ...sent, data: recent });
  h.records.set("comunicados/futuro", { ...sent, ativo: false, agendado: true });
  h.records.set("comunicados/pendente", { ...sent, enviado: false });
  h.records.set("comunicados/aviso_manual", { ativo: true, agendado: false, data: old });
  const result = await h.api.limparNotificacoesEnviadasAntigas();
  assert.equal(result.deleted, 4);
  assert.equal(h.records.has("comunicados/publicado"), false);
  assert.equal(h.records.has("comunicados/aviso_manual"), false);
  assert.equal(h.records.has("usuarios/driver@example.invalid/comunicados/abertura"), false);
  assert.equal(h.records.has("usuarios/other@example.invalid/comunicados/vencida"), false);
  assert.equal(h.records.has("comunicados/recente"), true);
  assert.equal(h.records.has("comunicados/futuro"), true);
  assert.equal(h.records.has("comunicados/pendente"), true);
  assert.equal(h.records.has("ocorrencias/o1"), true);
});

test("limpeza avança páginas mesmo quando encontra muitos comunicados pendentes", async () => {
  const h = harness();
  const old = h.Timestamp.fromMillis(Date.now() - 60 * 3600000);
  for (let i = 0; i < 405; i++) {
    h.records.set(`comunicados/pendente_${String(i).padStart(4, "0")}`, {
      ativo: true, agendado: false, data: old, enviado: false,
    });
  }
  for (let i = 0; i < 10; i++) {
    h.records.set(`comunicados/publicado_${i}`, {
      ativo: true, agendado: false,
      data: h.Timestamp.fromMillis(old.toMillis() + 1000), enviado: true,
    });
  }
  const result = await h.api.limparNotificacoesEnviadasAntigas();
  assert.equal(result.deleted, 10);
  assert.equal([...h.records.keys()].filter(key => key.startsWith("comunicados/pendente_")).length, 405);
  assert.equal([...h.records.keys()].some(key => key.startsWith("comunicados/publicado_")), false);
});

test("aviso criado antes de falhar o push também expira quando a ocorrência é resolvida", async () => {
  const h = harness();
  await h.api.prepareOccurrenceAlertsV3(h.noticeEvent(h.db.collection("ocorrencias").doc("o1")));
  const eventPath = [...h.records.keys()].find(p => p.startsWith("ocorrencia_notificacoes/"));
  const ref = h.db.collection("ocorrencia_notificacoes").doc(eventPath.split("/")[1]);
  h.failSend(true);
  await assert.rejects(h.api.sendOccurrenceAlertV3({ data: { ref } }));
  h.records.get("ocorrencias/o1").status = "RESOLVIDA";
  h.records.get(eventPath).proximaTentativa = h.Timestamp.fromMillis(0);
  await h.api.sendOccurrenceAlertV3({ data: { ref } });
  const inboxPath = [...h.records.keys()].find(p => p.startsWith("usuarios/driver@example.invalid/comunicados/"));
  assert.equal(h.records.get(inboxPath).cancelado, true);
  h.records.get(inboxPath).data = h.Timestamp.fromMillis(Date.now() - 49 * 3600000);
  await h.api.limparNotificacoesEnviadasAntigas();
  assert.equal(h.records.has(inboxPath), false);
  assert.equal(h.records.get("ocorrencias/o1").status, "RESOLVIDA");
});
