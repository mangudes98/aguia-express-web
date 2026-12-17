"use strict";

const { createHash, randomUUID } = require("node:crypto");
const { initializeApp } = require("firebase-admin/app");
const { getFirestore, Timestamp, FieldValue } = require("firebase-admin/firestore");
const { getMessaging } = require("firebase-admin/messaging");
const { getAuth } = require("firebase-admin/auth");
const { onCall, HttpsError } = require("firebase-functions/v2/https");
const { onDocumentWritten, onDocumentCreated } = require("firebase-functions/v2/firestore");
const { onSchedule } = require("firebase-functions/v2/scheduler");
const { ms, cycleOf, warningAt, canOperate, canDebit, validMoney, eligible } = require("./rules");

initializeApp();
const db = getFirestore();
const region = "us-central1";
const opts = { region };
// Callable endpoints need public Cloud Run invocation; authorization is still
// enforced inside each handler with Firebase Auth and the user's profile.
const callableOpts = { ...opts, invoker: "public" };
const queue = db.collection("ocorrencia_notificacoes");
const devices = db.collection("ocorrencia_dispositivos");
const hash = value => createHash("sha256").update(value).digest("hex");

// Agendador antigo preservado: mesma coleção, filtros, destinos e marcação.
// A inicialização do Admin é compartilhada com as funções de ocorrência.
exports.enviarNotificacoesAgendadas = onSchedule(
  { ...opts, schedule: "every 1 minutes" },
  async () => {
    const snapshot = await db.collection("notificacoes")
      .where("ativo", "==", true)
      .where("enviado", "==", false)
      .where("dataEnvio", "<=", Timestamp.now())
      .get();

    if (snapshot.empty) {
      console.log("Nenhuma notificação para enviar");
      return;
    }
    for (const doc of snapshot.docs) {
      const data = doc.data();
      const message = {
        notification: {
          title: data.titulo || "Notificação",
          body: data.mensagem || "",
        },
      };
      if (data.todos) message.topic = "comunicados";
      if (!data.todos && data.usuario) message.topic = data.usuario;
      try {
        await getMessaging().send(message);
        await doc.ref.update({ enviado: true, enviadoEm: Timestamp.now() });
        console.log("Enviado:", data.titulo);
      } catch (error) {
        console.error("Erro ao enviar:", error);
      }
    }
  },
);

// Remove somente notificações que o agendador já enviou há mais de 48 horas.
// Pendentes, futuras e notificações sem confirmação de envio são preservadas.
exports.limparNotificacoesEnviadasAntigas = onSchedule(
  {
    ...opts,
    schedule: "0 1 * * *",
    timeZone: "America/Sao_Paulo",
    timeoutSeconds: 540,
  },
  async () => {
    const cutoff = Timestamp.fromMillis(Date.now() - 48 * 60 * 60 * 1000);
    const pageSize = 400;
    const maxPages = 20;
    let deleted = 0;

    for (let page = 0; page < maxPages; page++) {
      const snapshot = await db.collection("notificacoes")
        .where("enviado", "==", true)
        .where("enviadoEm", "<", cutoff)
        .limit(pageSize)
        .get();

      if (snapshot.empty) break;
      await Promise.all(snapshot.docs.map(document => document.ref.delete()));
      deleted += snapshot.docs.length;
      if (snapshot.docs.length < pageSize) break;
    }

    // Inclui o histórico público e as caixas individuais, nunca os modelos
    // de agendamento. Pendentes de envio são preservados.
    let cursor;
    for (let page = 0; page < maxPages; page++) {
      let query = db.collectionGroup("comunicados")
        .where("ativo", "==", true)
        .where("agendado", "==", false)
        .where("data", "<", cutoff)
        .orderBy("data").limit(pageSize);
      if (cursor) query = query.startAfter(cursor);
      const snapshot = await query.get();
      if (snapshot.empty) break;
      const removable = snapshot.docs.filter(doc =>
        doc.data().enviado !== false || doc.data().cancelado === true);
      await Promise.all(removable.map(doc => doc.ref.delete()));
      deleted += removable.length;
      cursor = snapshot.docs.at(-1);
      if (snapshot.docs.length < pageSize) break;
    }

    console.log(`Notificações automáticas antigas removidas: ${deleted}`);
    return { deleted };
  },
);

function signedIn(request) {
  if (!request.auth?.token?.email) throw new HttpsError("unauthenticated", "Entre novamente.");
  return {
    uid: request.auth.uid,
    email: String(request.auth.token.email).trim().toLowerCase(),
  };
}
async function signedInAdmin(request) {
  const user = signedIn(request);
  const profiles = [
    db.collection("usuarios").doc(user.uid),
    db.collection("usuarios").doc(user.email),
  ];
  for (const profileRef of profiles) {
    const profile = await profileRef.get();
    if (profile.exists && profile.data()?.tipo === "admin") return user;
  }
  throw new HttpsError("permission-denied", "Somente administradores podem gerenciar contas.");
}
function id(value, name) {
  if (typeof value !== "string" || !value.trim() || value.includes("/") || value.length > 500) {
    throw new HttpsError("invalid-argument", `${name} inválido.`);
  }
  return value.trim();
}
function text(value, limit = 2000) {
  return typeof value === "string" ? value.trim().slice(0, limit) : "";
}
function normalizeEmail(value) {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}
async function loadManagedAccount(data) {
  const email = normalizeEmail(data?.email);
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new HttpsError("invalid-argument", "E-mail do usuário inválido.");
  }
  const selectedDocumentId = data?.documentId
    ? id(data.documentId, "Cadastro")
    : "";
  const authApi = getAuth();
  let account = null;
  try {
    account = await authApi.getUserByEmail(email);
  } catch (error) {
    if (error?.code !== "auth/user-not-found") {
      throw new HttpsError("internal", "Não foi possível localizar a conta.");
    }
  }

  const documentIds = [...new Set([
    selectedDocumentId,
    account?.uid || "",
    email,
  ].filter(Boolean))];
  const snapshots = await Promise.all(documentIds.map(documentId =>
    db.collection("usuarios").doc(documentId).get(),
  ));
  const profiles = snapshots.filter(snapshot => {
    if (!snapshot.exists) return false;
    const dataEmail = normalizeEmail(snapshot.data()?.email);
    if (dataEmail) return dataEmail === email;
    return snapshot.id === email || snapshot.id === account?.uid;
  });

  if (!account && profiles.length === 0) {
    throw new HttpsError("not-found", "Conta e cadastro do usuário não encontrados.");
  }
  if (account && profiles.length === 0) {
    throw new HttpsError("not-found", "Cadastro do usuário não encontrado.");
  }
  return { email, account, profiles, authApi };
}
function eventId(occurrenceId, cycle, kind) {
  return `${hash(occurrenceId)}_${cycle}_${kind}`;
}
function eventData(occurrenceId, data, kind) {
  return {
    occurrenceId, ciclo: cycleOf(data), kind, usuario: data.usuario,
    estado: "PENDENTE", proximaTentativa: Timestamp.now(),
    criadoEm: FieldValue.serverTimestamp(), enviados: [], tentativas: 0,
  };
}

exports.registerOccurrenceDevice = onCall(callableOpts, async request => {
  const user = signedIn(request);
  const token = id(request.data?.token, "Token");
  const installation = id(request.data?.installation, "Dispositivo");
  const ref = devices.doc(hash(installation));
  const profile = await db.collection("usuarios").doc(user.email).get();
  if (!profile.exists || profile.data().ativo === false) {
    throw new HttpsError("permission-denied", "Usuário não está ativo.");
  }
  await ref.set({
    usuario: user.email, uid: user.uid, token, tokenId: hash(token),
    atualizadoEm: FieldValue.serverTimestamp(),
  });
  return { ok: true };
});

exports.unregisterOccurrenceDevice = onCall(callableOpts, async request => {
  const user = signedIn(request);
  const ref = devices.doc(hash(id(request.data?.installation, "Dispositivo")));
  await db.runTransaction(async tx => {
    const doc = await tx.get(ref);
    if (doc.data()?.uid === user.uid) tx.delete(ref);
  });
  return { ok: true };
});

exports.adminChangeUserPassword = onCall(callableOpts, async request => {
  const admin = await signedInAdmin(request);
  const { email, account, profiles, authApi } = await loadManagedAccount(request.data);
  if (!account) {
    throw new HttpsError("not-found", "A conta não existe no Firebase Authentication.");
  }
  if (account.uid === admin.uid || email === admin.email) {
    throw new HttpsError("failed-precondition", "Use as configurações da sua própria conta para trocar sua senha.");
  }
  const password = request.data?.password;
  if (typeof password !== "string" || password.length < 6 || password.length > 128) {
    throw new HttpsError("invalid-argument", "A senha deve ter entre 6 e 128 caracteres.");
  }
  if (!profiles.length) {
    throw new HttpsError("not-found", "Cadastro do usuário não encontrado.");
  }
  await authApi.updateUser(account.uid, { password });
  await authApi.revokeRefreshTokens(account.uid);
  return { ok: true };
});

exports.adminDeleteUserAccount = onCall(callableOpts, async request => {
  const admin = await signedInAdmin(request);
  const { email, account, profiles, authApi } = await loadManagedAccount(request.data);
  if (account && (account.uid === admin.uid || email === admin.email)) {
    throw new HttpsError("failed-precondition", "Não é permitido apagar a própria conta por esta tela.");
  }
  if (profiles.some(profile => profile.id === admin.uid || profile.id === admin.email)) {
    throw new HttpsError("failed-precondition", "Não é permitido apagar a própria conta por esta tela.");
  }

  let profilesToDelete = [];
  await db.runTransaction(async transaction => {
    const currentProfiles = await Promise.all(
      profiles.map(profile => transaction.get(profile.ref)),
    );
    profilesToDelete = currentProfiles.filter(profile => profile.exists);
    if (profilesToDelete.length === 0) {
      throw new HttpsError("not-found", "Cadastro do usuário não encontrado.");
    }

    const deletingPaths = new Set(profilesToDelete.map(profile => profile.ref.path));
    if (profilesToDelete.some(profile => profile.data()?.tipo === "admin")) {
      const admins = await transaction.get(
        db.collection("usuarios").where("tipo", "==", "admin"),
      );
      const remainingAdmins = admins.docs.filter(profile =>
        !deletingPaths.has(profile.ref.path),
      );
      if (remainingAdmins.length === 0) {
        throw new HttpsError("failed-precondition", "Não é possível apagar o último administrador.");
      }
    }

    profilesToDelete.forEach(profile => transaction.delete(profile.ref));
  });

  if (account) {
    try {
      await authApi.deleteUser(account.uid);
    } catch (error) {
      // Reverte os documentos se a remoção da conta de autenticação falhar.
      const restoreProfiles = db.batch();
      profilesToDelete.forEach(profile => restoreProfiles.set(profile.ref, profile.data()));
      await restoreProfiles.commit();
      throw new HttpsError("internal", "Não foi possível apagar a conta; o cadastro foi restaurado.");
    }
  }
  return { ok: true, deletedAuthAccount: Boolean(account), deletedProfiles: profilesToDelete.length };
});

exports.actOnOccurrence = onCall(callableOpts, async request => {
  const user = signedIn(request);
  const data = request.data || {};
  const occurrenceId = id(data.occurrenceId, "Ocorrência");
  if (!["reabrir", "extravio"].includes(data.action)) {
    throw new HttpsError("invalid-argument", "Ação inválida.");
  }
  if (data.action === "extravio" &&
      (!validMoney(data.amount) || !Number.isFinite(data.debitDate) ||
       data.debitDate < Date.UTC(2020, 0, 1) || data.debitDate > Date.UTC(2100, 0, 1))) {
    throw new HttpsError("invalid-argument", "Informe valor e data válidos para o débito.");
  }
  if (data.action === "reabrir" &&
      (!Number.isFinite(data.dueAt) || data.dueAt <= Date.now() ||
       data.dueAt > Date.now() + 5 * 366 * 86400000)) {
    throw new HttpsError("invalid-argument", "Escolha um novo prazo futuro, de até cinco anos.");
  }
  const ref = db.collection("ocorrencias").doc(occurrenceId);
  // ID estável e transação impedem dois débitos por duplo clique ou retry.
  const movement = db.collection("ganhos").doc(`extravio_${hash(occurrenceId)}`);
  await db.runTransaction(async tx => {
    const profile = await tx.get(db.collection("usuarios").doc(user.email));
    if (!canOperate(profile.data())) {
      throw new HttpsError("permission-denied", "Somente o Operacional pode executar esta ação.");
    }
    const doc = await tx.get(ref);
    if (!doc.exists) throw new HttpsError("not-found", "Ocorrência não encontrada.");
    const current = doc.data();
    if (data.action === "extravio" && !canDebit(profile.data())) {
      throw new HttpsError("permission-denied", "Seu perfil não pode executar ações financeiras.");
    }
    if (current.status === "RESOLVIDA" && current.resultado === "EXTRAVIO") {
      // Uma repetição é inofensiva; não cria novo movimento.
      if (data.action === "extravio") return;
    }
    const isOpen = current.status === "OCORRENCIA";
    const isAnalysis = current.status === "ANALISE";
    const expired = ms(current.prazo) && ms(current.prazo) <= Date.now();
    if (data.action === "extravio" && !isOpen && !isAnalysis) {
      throw new HttpsError(
        "failed-precondition",
        "A ocorrência precisa estar aberta ou aguardando análise.",
      );
    }
    if (data.action === "reabrir" && !isAnalysis && !(isOpen && expired)) {
      throw new HttpsError(
        "failed-precondition",
        "A ocorrência precisa estar em análise ou vencida para receber novo prazo.",
      );
    }
    const packageRef = db.collection("controle_codigos").doc(id(current.packageDocumentId, "Pacote"));
    const packageDoc = await tx.get(packageRef);
    if (!packageDoc.exists || packageDoc.data().ocorrenciaId !== occurrenceId) {
      throw new HttpsError("failed-precondition", "O vínculo do pacote com a ocorrência mudou.");
    }
    const now = Timestamp.now();
    if (data.action === "reabrir") {
      if (data.dueAt <= now.toMillis()) {
        throw new HttpsError("invalid-argument", "O novo prazo já venceu.");
      }
      const due = Timestamp.fromMillis(data.dueAt);
      tx.update(ref, {
        status: "OCORRENCIA",
        prazo: due, prazoInicio: now, cicloPrazo: cycleOf(current) + 1,
        aviso70Em: Timestamp.fromMillis(Math.floor(now.toMillis() + (data.dueAt - now.toMillis()) * 0.7)),
        aviso70Pendente: true,
        avisoVencidoPendente: true,
        reabertaEm: now, reabertaPor: user.email,
        historicoPrazos: FieldValue.arrayUnion([{
          prazoAnterior: current.prazo, novoPrazo: due, data: now,
          usuario: user.email, observacao: text(data.notes),
        }]),
      });
      tx.update(packageRef, {
        ocorrenciaAberta: true,
        statusOcorrencia: "OCORRENCIA",
        historico: FieldValue.arrayUnion({
          status: "OCORRENCIA_REABERTA", dataHora: now,
          ocorrenciaId: occurrenceId, usuario: user.email,
        }),
      });
      return;
    }
    const carrierId = id(data.carrierId, "Transportadora");
    const carrier = await tx.get(db.collection("transportadoras").doc(carrierId));
    if (!carrier.exists || carrier.data().ativo === false) {
      throw new HttpsError("failed-precondition", "Selecione uma transportadora ativa.");
    }
    const priorMovement = await tx.get(movement);
    if (priorMovement.exists) {
      throw new HttpsError("already-exists", "Este extravio já possui um débito. Verifique o lançamento.");
    }
    const value = Math.round(data.amount * 100) / 100;
    const date = Timestamp.fromMillis(data.debitDate);
    const carrierName = String(carrier.data().nome || carrierId);
    const note = text(data.notes);
    tx.create(movement, {
      usuario: current.usuario, tipo: "debito", valor: value,
      observacao: `Extravio do pacote ${current.codigo || ""}${note ? ` — ${note}` : ""}`,
      data: date, transportadoraId: carrierId, transportadoraNome: carrierName,
      ocorrenciaId: occurrenceId, criadoPor: user.email, criadoEm: now,
    });
    tx.update(ref, {
      status: "RESOLVIDA", resultado: "EXTRAVIO",
      aviso70Pendente: false, avisoVencidoPendente: false,
      resolvidaEm: now, resolvidaPor: user.email,
      extravio: {
        valor: value, data: date, transportadoraId: carrierId,
        transportadoraNome: carrierName, observacao: note, ganhoId: movement.id,
      },
    });
    tx.update(packageRef, {
      ocorrenciaAberta: false, statusOcorrencia: "RESOLVIDA",
      resultadoOcorrencia: "EXTRAVIO", ocorrenciaResolvidaEm: now,
      historico: FieldValue.arrayUnion([{
        status: "OCORRENCIA_EXTRAVIO", dataHora: now,
        ocorrenciaId: occurrenceId, usuario: user.email,
      }]),
    });
  });
  return { ok: true };
});

// Atende também versões anteriores: deriva o início de criadoEm, sem alterar status.
exports.prepareOccurrenceAlertsV3 = onDocumentWritten(
  { ...opts, document: "ocorrencias/{occurrenceId}", retry: true },
  async event => {
    if (!event.data?.after.exists) return;
    const ref = event.data.after.ref;
    await db.runTransaction(async tx => {
      const doc = await tx.get(ref);
      const data = doc.data();
      if (!data || data.status !== "OCORRENCIA") return;
      const cycle = cycleOf(data);
      const at = warningAt(data);
      if (!at || !data.usuario) return;
      const notice = queue.doc(eventId(doc.id, cycle, "abertura"));
      const exists = await tx.get(notice);
      // Metadados só são preparados uma vez por ciclo; não reiniciar o relógio.
      if (data.cicloAlertas !== cycle) {
        tx.update(ref, {
          cicloAlertas: cycle, aviso70Em: Timestamp.fromMillis(at),
          aviso70Pendente: true, avisoVencidoPendente: true,
        });
      }
      if (!exists.exists) tx.create(notice, eventData(doc.id, data, "abertura"));
    });
  },
);

async function enqueueWarnings() {
  // Consulta pontual e limitada; páginas pequenas, sem varrer pacotes.
  for (let page = 0; page < 20; page++) {
    const docs = await db.collection("ocorrencias")
      .where("status", "==", "OCORRENCIA").where("aviso70Pendente", "==", true)
      .where("aviso70Em", "<=", Timestamp.now()).orderBy("aviso70Em").limit(100).get();
    if (docs.empty) return;
    for (const doc of docs.docs) {
      await db.runTransaction(async tx => {
        const fresh = await tx.get(doc.ref);
        const data = fresh.data();
        if (!data || data.status !== "OCORRENCIA" || data.aviso70Pendente !== true ||
            ms(data.aviso70Em) > Date.now()) return;
        const ref = queue.doc(eventId(doc.id, cycleOf(data), "prazo70"));
        const prior = await tx.get(ref);
        if (!prior.exists) tx.create(ref, eventData(doc.id, data, "prazo70"));
        tx.update(doc.ref, { aviso70Pendente: false });
      });
    }
  }
}

async function enqueueExpiredWarnings() {
  for (let page = 0; page < 20; page++) {
    const docs = await db.collection("ocorrencias")
      .where("status", "==", "OCORRENCIA")
      .where("avisoVencidoPendente", "==", true)
      .where("prazo", "<=", Timestamp.now())
      .orderBy("prazo").limit(100).get();
    if (docs.empty) return;
    for (const doc of docs.docs) {
      await db.runTransaction(async tx => {
        const fresh = await tx.get(doc.ref);
        const data = fresh.data();
        if (!data || data.status !== "OCORRENCIA" ||
            data.avisoVencidoPendente !== true || ms(data.prazo) > Date.now()) return;
        const ref = queue.doc(eventId(doc.id, cycleOf(data), "vencida"));
        const prior = await tx.get(ref);
        if (!prior.exists) tx.create(ref, eventData(doc.id, data, "vencida"));
        tx.update(doc.ref, { avisoVencidoPendente: false });
      });
    }
  }
}

async function cancelNotice(ref, inbox, owner) {
  await db.runTransaction(async tx => {
    const current = await tx.get(ref);
    const storedInbox = await tx.get(inbox);
    if (current.data()?.dono !== owner) return;
    tx.update(ref, { estado: "CANCELADO" });
    if (storedInbox.exists) tx.update(inbox, { cancelado: true });
  });
}

async function deliver(ref) {
  const owner = randomUUID();
  const notice = await db.runTransaction(async tx => {
    const snapshot = await tx.get(ref);
    const data = snapshot.data();
    if (!data || data.estado === "ENVIADO" || data.estado === "CANCELADO" ||
        ms(data.proximaTentativa) > Date.now()) return null;
    tx.update(ref, {
      estado: "PROCESSANDO", dono: owner,
      proximaTentativa: Timestamp.fromMillis(Date.now() + 5 * 60000),
      tentativas: FieldValue.increment(1),
    });
    return data;
  });
  if (!notice) return;
  const inbox = db.collection(`usuarios/${notice.usuario}/comunicados`).doc(ref.id);
  try {
    const occurrence = await db.collection("ocorrencias").doc(notice.occurrenceId).get();
    if (!eligible(occurrence.data(), notice)) {
      await cancelNotice(ref, inbox, owner);
      return;
    }
    const data = occurrence.data();
    const title = notice.kind === "abertura" ? "Ocorrência para resolver"
        : notice.kind === "vencida" ? "Ocorrência vencida"
          : "Atenção: 70% do prazo já passou";
    const body = notice.kind === "abertura"
        ? `Pacote ${data.codigo}. Consulte a ocorrência e resolva até o prazo informado.`
        : notice.kind === "vencida"
          ? `O prazo do pacote ${data.codigo} venceu. Ele poderá ser tratado como extravio após avaliação do Operacional.`
          : `Resolva o pacote ${data.codigo} antes do vencimento do prazo da ocorrência.`;
    // Mesmo formato da tela Comunicados, mas em uma caixa individual protegida.
    // Criar o histórico independe do FCM: ele continua visível se o push falhar.
    const ready = await db.runTransaction(async tx => {
      const fresh = await tx.get(ref);
      const live = await tx.get(occurrence.ref);
      const storedInbox = await tx.get(inbox);
      if (fresh.data()?.dono !== owner) return false;
      if (!eligible(live.data(), notice)) {
        tx.update(ref, { estado: "CANCELADO" });
        if (storedInbox.exists) tx.update(inbox, { cancelado: true });
        return false;
      }
      if (!fresh.data().comunicadoCriadoEm) {
        const now = Timestamp.now();
        tx.set(inbox, {
          id: ref.id, titulo: title, mensagem: body, usuario: notice.usuario,
          ativo: true, agendado: false, repeticao: "nenhuma",
          importante: false, push: true, enviado: false, data: now,
          expiraEm: Timestamp.fromMillis(now.toMillis() + 48 * 3600000),
          tipo: "ocorrencia", occurrenceId: notice.occurrenceId,
          kind: notice.kind, ciclo: notice.ciclo,
        });
        tx.update(ref, { comunicadoCriadoEm: now });
      }
      return true;
    });
    if (!ready) return;
    const account = await getAuth().getUserByEmail(notice.usuario);
    // Tópicos FCM não são uma barreira de autorização. O push contém somente
    // texto genérico, sem código, motivo, e-mail ou dados privados da ocorrência.
    // Os detalhes só são lidos na caixa individual autenticada.
    const topic = `ocorrencias_${Buffer.from(account.uid, "utf8").toString("hex")}`;
    const live = await occurrence.ref.get();
    if (!eligible(live.data(), notice)) {
      await cancelNotice(ref, inbox, owner);
      return;
    }
    await getMessaging().send({
      topic,
      notification: {
        title: notice.kind === "abertura" ? "Nova ocorrência"
          : notice.kind === "vencida" ? "Prazo de ocorrência vencido"
            : "Atenção: 70% do prazo já passou",
        body: notice.kind === "abertura"
          ? "Você tem uma ocorrência para resolver. Confira Comunicados no aplicativo."
          : notice.kind === "vencida"
            ? "Consulte Comunicados. O caso poderá ser avaliado como extravio pelo Operacional."
            : "Resolva a ocorrência antes do vencimento. Confira Comunicados no aplicativo.",
      },
      data: { tipo: "comunicado_ocorrencia", destino: topic, eventId: ref.id },
      android: { priority: "high", ttl: 3600000,
        notification: { channelId: "ocorrencias", tag: ref.id, sound: "default" } },
      apns: { headers: { "apns-collapse-id": ref.id.slice(-64) },
        payload: { aps: { sound: "default" } } },
    });
    await db.runTransaction(async tx => {
      const fresh = await tx.get(ref);
      const storedInbox = await tx.get(inbox);
      if (fresh.data()?.dono !== owner) return;
      tx.update(ref, {
        estado: "ENVIADO",
        atualizadoEm: FieldValue.serverTimestamp(),
      });
      if (storedInbox.exists) tx.update(inbox, {
        enviado: true, enviadoEm: FieldValue.serverTimestamp(),
      });
    });
  } catch (error) {
    // Retentar após lease; nunca registrar tokens ou dados pessoais nos logs.
    console.error("Falha temporária no envio de ocorrência", error.code || "unknown");
    throw error;
  }
}

exports.sendOccurrenceAlertV3 = onDocumentCreated(
  { ...opts, document: "ocorrencia_notificacoes/{noticeId}", retry: true },
  event => deliver(event.data.ref),
);

exports.checkOccurrenceDeadlinesV2 = onSchedule(
  { ...opts, schedule: "every 1 minutes", timeZone: "America/Sao_Paulo", timeoutSeconds: 540 },
  async () => {
    await enqueueWarnings();
    await enqueueExpiredWarnings();
    // Lease vencido e falhas temporárias voltam à fila sem repetir sucessos conhecidos.
    for (const state of ["PENDENTE", "PROCESSANDO"]) {
      const pending = await queue.where("estado", "==", state)
        .where("proximaTentativa", "<=", Timestamp.now())
        .orderBy("proximaTentativa").limit(100).get();
      for (const notice of pending.docs) {
        try {
          await deliver(notice.ref);
        } catch (_) {
          // Um aparelho/aviso indisponível não impede os outros entregadores.
          // O lease permite retentar este registro após cinco minutos.
        }
      }
    }
  },
);
