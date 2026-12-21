import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import type { Session } from "@supabase/supabase-js";
import { supabase, type BusinessSupabaseClient } from "../lib/supabase";
import {
  createCreatorGateway, type CreatorGateway, type PublicationDraft, type PublicationSchedule,
  type PublicationScheduleTime,
} from "./creatorApi";
import { createCreatorReelGateway, type CreatorReelGateway } from "./creatorReelApi";
import "./creatorStudio.css";

type DraftCursor = Awaited<ReturnType<CreatorGateway["listDrafts"]>>["nextCursor"];
type ScheduleCursor = Awaited<ReturnType<CreatorGateway["listSchedules"]>>["nextCursor"];
type ScheduleEditor = { draft: PublicationDraft } | { schedule: PublicationSchedule };
type SaveAttempt = { files: File[]; caption: string; clientRequestId: string };
type ScheduleAttempt =
  | { kind: "schedule"; input: Parameters<CreatorGateway["schedulePublicationDraft"]>[0] }
  | { kind: "reschedule"; input: Parameters<CreatorGateway["reschedulePublication"]>[0] }
  | { kind: "cancel" | "retry"; input: Parameters<CreatorGateway["cancelPublicationSchedule"]>[0] };
type VideoSaveAttempt = { file: File; caption: string; clientRequestId: string };
type Attempt = { kind: "save"; input: SaveAttempt } | { kind: "save-video"; input: VideoSaveAttempt } | ScheduleAttempt;

const stateLabels: Record<PublicationSchedule["state"], string> = {
  scheduled: "Programada",
  claimed: "En curso",
  materializing: "En curso",
  publishing: "Publicando",
  published: "Publicada",
  retryable_failed: "Fallo recuperable",
  terminal_failed: "Fallo definitivo",
  cancelled: "Cancelada",
  reconcile_pending: "Pendiente de conciliación",
};

function knownOutcome(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const detail = error as { outcomeKnown?: unknown; code?: unknown };
  if (typeof detail.outcomeKnown === "boolean") return detail.outcomeKnown;
  return ["invalid_input", "invalid_time", "auth", "forbidden", "conflict", "stale_revision", "retry_forbidden", "not_available"].includes(String(detail.code));
}

function errorMessage(error: unknown): string {
  const code = error && typeof error === "object" ? (error as { code?: string }).code : undefined;
  const messages: Record<string, string> = {
    invalid_input: "Revisa los archivos y datos de la publicación.",
    invalid_time: "Revisa la fecha, zona horaria y desfase UTC.",
    auth: "Tu sesión ya no está disponible. Inicia sesión nuevamente.",
    forbidden: "No tienes acceso a ese contenido.",
    conflict: "La acción entra en conflicto con una operación existente. Actualiza las listas.",
    stale_revision: "El contenido cambió. Actualiza las listas e inténtalo nuevamente.",
    retry_forbidden: "Esta publicación no admite otro intento.",
    not_available: "La programación de Reels todavía no está disponible.",
  };
  return code && messages[code] ? messages[code] : "No se pudo confirmar la operación. Conservamos tus datos para reintentar.";
}

function defaultZone() {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
}

function displayDate(value: string) {
  return new Date(value).toLocaleDateString("es", { dateStyle: "medium" });
}

function Brand() {
  return <a className="creator-brand" href="/creators"><span className="creator-brand-icon" aria-hidden="true">N</span><span>Nelyon <small>Creator Studio</small></span></a>;
}

function CreatorLogin({ client }: { client: BusinessSupabaseClient }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const result = await client.auth.signInWithPassword({ email: email.trim(), password });
      if (result.error) throw result.error;
      if (!result.data.session) throw new Error("Missing authenticated session");
    } catch {
      setError("No pudimos iniciar sesión. Verifica tus datos e inténtalo nuevamente.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="creator-studio creator-login">
      <div className="creator-login-intro">
        <Brand />
        <div>
          <h1>Tu contenido, desde tu computadora.</h1>
          <p>Prepara tus fotografías y carruseles, guarda borradores y elige cuándo se publicarán.</p>
        </div>
      </div>
      <div className="creator-login-panel">
        <form onSubmit={submit} className="creator-login-form">
          <h2>Inicia sesión</h2>
          <p>Utiliza tu cuenta de Nelyon.</p>
          <label>Correo electrónico
            <input type="email" autoComplete="email" required value={email} onChange={event => setEmail(event.target.value)} />
          </label>
          <label>Contraseña
            <input type="password" autoComplete="current-password" required value={password} onChange={event => setPassword(event.target.value)} />
          </label>
          {error && <p role="alert" className="creator-error">{error}</p>}
          <button className="creator-primary" disabled={busy} type="submit">{busy ? "Accediendo…" : "Entrar al estudio"}</button>
        </form>
      </div>
    </main>
  );
}

function PreviewImage({ file }: { file: File }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (typeof URL.createObjectURL !== "function") return;
    const preview = URL.createObjectURL(file);
    setUrl(preview);
    return () => URL.revokeObjectURL(preview);
  }, [file]);
  return url ? <img src={url} alt={file.name} /> : <span>{file.name}</span>;
}

function StudioWorkspace({ gateway, reelGateway, session, client }: {
  reelGateway: CreatorReelGateway;
  gateway: CreatorGateway;
  session: Session;
  client: BusinessSupabaseClient;
}) {
  const [capability, setCapability] = useState({ uploadEnabled: false, scheduleEnabled: false });
  const [checkingVideo, setCheckingVideo] = useState(true);
  const [files, setFiles] = useState<File[]>([]);
  const [caption, setCaption] = useState("");
  const [resumeDraft, setResumeDraft] = useState<PublicationDraft | null>(null);
  const [drafts, setDrafts] = useState<PublicationDraft[]>([]);
  const [schedules, setSchedules] = useState<PublicationSchedule[]>([]);
  const [draftCursor, setDraftCursor] = useState<DraftCursor>(null);
  const [scheduleCursor, setScheduleCursor] = useState<ScheduleCursor>(null);
  const [loading, setLoading] = useState(true);
  const [listError, setListError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<Attempt | null>(null);
  const [progress, setProgress] = useState<{ completed: number; total: number } | null>(null);
  const [editor, setEditor] = useState<ScheduleEditor | null>(null);
  const [localTime, setLocalTime] = useState("");
  const [zone, setZone] = useState(defaultZone);
  const [offset, setOffset] = useState("");
  const actionRef = useRef<Attempt | null>(null);
  const actionAbort = useRef<AbortController | null>(null);
  const readAbort = useRef<AbortController | null>(null);
  const running = useRef(false);
  const mounted = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const videoSelected = files.some(file => file.type.startsWith("video/"));
  const validImages = files.length > 0 && files.length <= 10 && files.every(file => file.type.startsWith("image/") && file.size > 0);
  const validVideo = files.length === 1 && ["video/mp4", "video/quicktime", "video/webm"].includes(files[0].type)
    && files[0].size > 0 && files[0].size <= 200_000_000;
  const locked = busy || pending !== null;
  const schedulableDraft = (draft: PublicationDraft) => draft.kind !== "reel"
    || (capability.scheduleEnabled && draft.videoStatus === "ready");
  const captionLength = Array.from(caption.trim()).length;
  const canSave = (resumeDraft ? validVideo && capability.uploadEnabled : validImages || (validVideo && capability.uploadEnabled))
    && captionLength <= 300 && (!videoSelected || captionLength > 0);

  useEffect(() => {
    let active = true;
    setCheckingVideo(true);
    setCapability({ uploadEnabled: false, scheduleEnabled: false });
    void Promise.resolve().then(() => reelGateway.capability()).then(result => {
      if (active) setCapability({ uploadEnabled: result.uploadEnabled === true,
        scheduleEnabled: result.uploadEnabled === true && result.scheduleEnabled === true });
    }).catch(() => {}).finally(() => { if (active) setCheckingVideo(false); });
    return () => { active = false; };
  }, [reelGateway]);

  const refresh = useCallback(async (more?: { drafts?: DraftCursor; schedules?: ScheduleCursor }) => {
    readAbort.current?.abort();
    const controller = new AbortController();
    readAbort.current = controller;
    const current = () => !controller.signal.aborted && mounted.current;
    setLoading(true);
    setListError(null);
    try {
      const [draftPage, schedulePage] = await Promise.all([
        !more || more.drafts
          ? gateway.listDrafts({ limit: 20, cursor: more?.drafts, signal: controller.signal })
          : Promise.resolve(null),
        !more || more.schedules
          ? gateway.listSchedules({ limit: 20, cursor: more?.schedules, signal: controller.signal })
          : Promise.resolve(null),
      ]);
      if (!current()) return;
      if (draftPage) {
        setDrafts(previous => more ? [...new Map([...previous, ...draftPage.items].map(item => [item.id, item])).values()] : draftPage.items);
        setDraftCursor(draftPage.nextCursor);
      }
      if (schedulePage) {
        setSchedules(previous => more ? [...new Map([...previous, ...schedulePage.items].map(item => [item.id, item])).values()] : schedulePage.items);
        setScheduleCursor(schedulePage.nextCursor);
      }
    } catch {
      if (current()) setListError("No pudimos cargar tu contenido. Actualiza para volver a intentarlo.");
    } finally {
      if (current()) setLoading(false);
    }
  }, [gateway]);

  useEffect(() => {
    mounted.current = true;
    void refresh();
    return () => {
      mounted.current = false;
      actionAbort.current?.abort();
      readAbort.current?.abort();
    };
  }, [refresh]);

  function updateFiles(next: File[]) {
    if (locked) return;
    setFiles(next);
    setActionError(null);
    setNotice(null);
  }

  async function runAttempt(attempt: Attempt) {
    if (running.current) return;
    if (actionRef.current && actionRef.current !== attempt) return;
    const controller = new AbortController();
    running.current = true;
    actionRef.current = attempt;
    actionAbort.current = controller;
    setPending(attempt);
    setBusy(true);
    setActionError(null);
    setNotice(null);
    const current = () => mounted.current && !controller.signal.aborted;
    try {
      switch (attempt.kind) {
        case "save":
        case "save-video": {
          const onProgress = (completed: number, total: number) => { if (current()) setProgress({ completed, total }); };
          const draft = attempt.kind === "save"
            ? await gateway.saveDraft({ ...attempt.input, signal: controller.signal, onProgress })
            : await reelGateway.saveVideoDraft({ ...attempt.input, signal: controller.signal, onProgress });
          if (!current()) return;
          setFiles([]);
          setCaption("");
          setResumeDraft(null);
          if (inputRef.current) inputRef.current.value = "";
          setDrafts(previous => [draft, ...previous.filter(item => item.id !== draft.id)]);
          setNotice(attempt.kind === "save" ? "Borrador guardado. Ya puedes programarlo." : "Borrador de Reel guardado de forma privada.");
          break;
        }
        case "schedule":
          await gateway.schedulePublicationDraft({ ...attempt.input, signal: controller.signal });
          if (current()) setNotice("Publicación programada.");
          break;
        case "reschedule":
          await gateway.reschedulePublication({ ...attempt.input, signal: controller.signal });
          if (current()) setNotice("Programación actualizada.");
          break;
        case "cancel":
          await gateway.cancelPublicationSchedule({ ...attempt.input, signal: controller.signal });
          if (current()) setNotice("Programación cancelada.");
          break;
        case "retry":
          await gateway.retryPublicationSchedule({ ...attempt.input, signal: controller.signal });
          if (current()) setNotice("Reintento solicitado.");
          break;
      }
      if (!current()) return;
      setEditor(null);
      actionRef.current = null;
      setPending(null);
      await refresh();
    } catch (error) {
      if (!mounted.current) return;
      setActionError(controller.signal.aborted ? "Operación interrumpida. Puedes reintentar con los mismos datos." : errorMessage(error));
      if (!controller.signal.aborted && knownOutcome(error)) {
        actionRef.current = null;
        setPending(null);
      }
    } finally {
      running.current = false;
      if (mounted.current) {
        setBusy(false);
        setProgress(null);
      }
    }
  }

  function save(event: FormEvent) {
    event.preventDefault();
    if (locked || !canSave) return;
    const clientRequestId = resumeDraft?.clientRequestId ?? crypto.randomUUID();
    void runAttempt(videoSelected
      ? { kind: "save-video", input: { file: files[0], caption, clientRequestId } }
      : { kind: "save", input: { files: [...files], caption, clientRequestId } });
  }

  function resumeVideo(draft: PublicationDraft) {
    if (locked || !capability.uploadEnabled || draft.kind !== "reel" || draft.state !== "draft" || draft.videoStatus === "ready") return;
    setResumeDraft(draft);
    setFiles([]);
    setCaption(draft.caption);
    setActionError(null);
    setNotice("Selecciona el mismo archivo de video para reanudar la carga.");
    if (inputRef.current) { inputRef.current.value = ""; inputRef.current.focus(); }
  }

  function openSchedule(next: ScheduleEditor) {
    if (locked || ("draft" in next && !schedulableDraft(next.draft))) return;
    setEditor(next);
    setLocalTime("schedule" in next ? next.schedule.localScheduledAt.slice(0, 16) : "");
    setZone("schedule" in next ? next.schedule.timezoneName : defaultZone());
    setOffset("schedule" in next && next.schedule.utcOffsetMinutes !== null ? String(next.schedule.utcOffsetMinutes) : "");
    setActionError(null);
    setNotice(null);
  }

  function submitSchedule(event: FormEvent) {
    event.preventDefault();
    if (locked || !editor || ("draft" in editor && !schedulableDraft(editor.draft))) return;
    let validZone = true;
    try {
      new Intl.DateTimeFormat("es", { timeZone: zone.trim() });
    } catch {
      validZone = false;
    }
    const utcOffsetMinutes = offset.trim() === "" ? null : Number(offset);
    if (!localTime || !zone.trim() || !validZone || (utcOffsetMinutes !== null && (!Number.isInteger(utcOffsetMinutes) || Math.abs(utcOffsetMinutes) > 840))) {
      setActionError("Revisa la fecha, zona horaria y desfase UTC.");
      return;
    }
    const time: PublicationScheduleTime = { localScheduledAt: localTime, timezoneName: zone.trim(), utcOffsetMinutes };
    const clientCommandId = crypto.randomUUID();
    const attempt: ScheduleAttempt = "draft" in editor
      ? { kind: "schedule", input: { ...time, draftId: editor.draft.id, expectedRevision: editor.draft.revision, clientCommandId } }
      : { kind: "reschedule", input: { ...time, scheduleId: editor.schedule.id, expectedRevision: editor.schedule.revision, clientCommandId } };
    void runAttempt(attempt);
  }

  function scheduleAction(kind: "cancel" | "retry", schedule: PublicationSchedule) {
    if (locked) return;
    if (kind === "cancel" && !window.confirm("¿Cancelar esta programación? El borrador seguirá disponible.")) return;
    void runAttempt({ kind, input: { scheduleId: schedule.id, expectedRevision: schedule.revision, clientCommandId: crypto.randomUUID() } });
  }

  async function logout() {
    if (busy) return;
    setActionError(null);
    try {
      const { error } = await client.auth.signOut();
      if (error) throw error;
    } catch {
      setActionError("No pudimos cerrar la sesión. Inténtalo nuevamente.");
    }
  }

  const activeDraftIds = new Set(schedules.filter(item => item.state !== "cancelled" && item.state !== "terminal_failed" && item.state !== "published").map(item => item.draftId));

  return (
    <main className="creator-studio">
      <header className="creator-header">
        <Brand />
        <div className="creator-account">
          <span>{session.user.email ?? "Mi cuenta"}</span>
          <button type="button" className="creator-secondary" disabled={busy} onClick={() => void logout()}>Cerrar sesión</button>
        </div>
      </header>
      <div className="creator-layout">
        <aside className="creator-sidebar">
          <nav aria-label="Secciones del estudio">
            <a href="#crear">Crear publicación</a>
            <a href="#borradores">Borradores</a>
            <a href="#programados">Programados</a>
          </nav>
          <a href="/creators" className="creator-back">Volver a Nelyon</a>
        </aside>
        <div className="creator-main">
          <header className="creator-heading">
            <div><h1>Mis contenidos</h1><p>Crea y programa publicaciones desde tu escritorio.</p></div>
            <button type="button" className="creator-secondary" disabled={loading || busy} onClick={() => void refresh()}>{loading ? "Actualizando…" : "Actualizar"}</button>
          </header>
          {listError && <p role="alert" className="creator-error">{listError}</p>}
          {actionError && <div role="alert" className="creator-error">{actionError}{pending && !busy && <button className="creator-secondary" type="button" onClick={() => void runAttempt(pending)}>Reintentar misma acción</button>}</div>}
          {notice && <p className="creator-notice" role="status">{notice}</p>}
          <section id="crear" className="creator-card">
            <h2>Crear publicación</h2>
            <form onSubmit={save} className="creator-composer">
              <div>
                {resumeDraft && <div className="creator-warning" role="status">Reanudando un borrador existente. Selecciona el mismo video. <button className="creator-link" type="button" disabled={locked} onClick={() => { setResumeDraft(null); setFiles([]); setCaption(""); if (inputRef.current) inputRef.current.value = ""; }}>Cancelar reanudación</button></div>}
                <label className={"creator-dropzone" + (locked ? " creator-disabled" : "")}>
                  <span className="creator-upload-icon" aria-hidden="true">↑</span>
                  <strong>Selecciona contenido</strong>
                  <span>Hasta 10 fotografías o un video por publicación.</span>
                  <input ref={inputRef} type="file" aria-label="Seleccionar archivos multimedia" multiple={!resumeDraft} accept={resumeDraft ? "video/mp4,video/quicktime,video/webm" : "image/*,video/*"} disabled={locked} onChange={event => updateFiles(Array.from(event.target.files ?? []))} />
                </label>
                {files.length > 0 && <div className="creator-previews">
                  {files.map((file, index) => file.type.startsWith("image/")
                    ? <div className="creator-preview" key={index}><PreviewImage file={file} /></div>
                    : <div className="creator-preview creator-video-file" key={index}><span>Video</span><small>{file.name}</small></div>)}
                </div>}
                {videoSelected && <p className="creator-warning" role="status">{checkingVideo
                  ? "Verificando la disponibilidad de video…"
                  : !capability.uploadEnabled ? "La subida y programación de video desde el estudio todavía no está habilitada. Puedes preparar fotografías y carruseles."
                    : !validVideo ? "Selecciona un único video MP4, MOV o WebM de hasta 200 MB. No lo mezcles con fotografías."
                      : capability.scheduleEnabled ? "El video se preparará como borrador privado." : "El video se guardará como borrador privado. La programación de Reels continúa pendiente de activación."}</p>}
                {files.length > 0 && !videoSelected && !validImages && <p className="creator-warning">Selecciona de 1 a 10 imágenes válidas.</p>}
                {files.length > 0 && <button type="button" className="creator-link" disabled={locked} onClick={() => { updateFiles([]); if (inputRef.current) inputRef.current.value = ""; }}>Quitar selección</button>}
              </div>
              <div className="creator-compose-fields">
                <label>{videoSelected ? "Descripción (obligatoria para video)" : "Descripción"}<textarea value={caption} onChange={event => setCaption(event.target.value)} disabled={locked || !!resumeDraft} rows={5} maxLength={300} placeholder="Escribe algo para tu publicación…" /></label>
                {progress && <div className="creator-progress" role="status"><progress value={progress.completed} max={progress.total} />{pending?.kind === "save-video" ? "Subido " + Math.floor(progress.completed / Math.max(1, progress.total) * 100) + "%" : "Subidos " + progress.completed + " de " + progress.total + " archivos."}</div>}
                <button type="submit" className="creator-primary" disabled={locked || !canSave}>{busy && (pending?.kind === "save" || pending?.kind === "save-video") ? "Guardando…" : "Guardar borrador"}</button>
                {busy && pending?.kind === "save-video" && <button className="creator-secondary" type="button" onClick={() => { setActionError("Subida pausada. Puedes reintentar con el mismo archivo."); actionAbort.current?.abort(); }}>Pausar subida</button>}
              </div>
            </form>
          </section>
          <section id="borradores" className="creator-card">
            <h2>Borradores</h2>
            {loading && drafts.length === 0 ? <p>Cargando borradores…</p> : drafts.length === 0 ? <p>No tienes borradores para mostrar.</p> :
              <ul className="creator-content-list">{drafts.map(draft => (
                <li key={draft.id}>
                  <span className="creator-content-icon" aria-hidden="true">{draft.kind === "carousel" ? "▧" : draft.kind === "reel" ? "▶" : "▣"}</span>
                  <div className="creator-content-copy"><strong>{draft.caption.trim() || "Sin descripción"}</strong><small>{draft.kind === "carousel" ? "Carrusel" : draft.kind === "reel" ? "Reel" : "Foto"} · {displayDate(draft.updatedAt)}{draft.kind === "reel" && draft.videoStatus ? " · " + ({ ready: "Video preparado", processing: "Procesando video", uploading: "Subiendo video", pending: "Carga pendiente", failed: "Carga fallida", delete_pending: "Eliminación pendiente", deleted: "Eliminado" } as Record<string,string>)[draft.videoStatus] : ""}</small></div>
                  {draft.kind === "reel" && draft.state === "draft" && draft.videoStatus !== "ready" && capability.uploadEnabled && <button className="creator-link" type="button" disabled={locked || activeDraftIds.has(draft.id)} onClick={() => resumeVideo(draft)}>Reanudar carga</button>}
                  {draft.state === "draft" ? <button className="creator-secondary" disabled={locked || activeDraftIds.has(draft.id) || !schedulableDraft(draft)} type="button" onClick={() => openSchedule({ draft })}>{!schedulableDraft(draft) ? "Programación pendiente" : activeDraftIds.has(draft.id) ? "Programado" : "Programar"}</button> : <span className="creator-status">{draft.state === "published" ? "Publicada" : "Eliminada"}</span>}
                </li>
              ))}</ul>}
            {draftCursor && <button type="button" className="creator-link" disabled={loading} onClick={() => void refresh({ drafts: draftCursor })}>Ver más borradores</button>}
          </section>
          <section id="programados" className="creator-card">
            <h2>Programados</h2>
            <p>El servidor publica tu contenido aunque cierres el navegador.</p>
            {loading && schedules.length === 0 ? <p>Cargando publicaciones…</p> : schedules.length === 0 ? <p>No tienes publicaciones programadas.</p> :
              <ul className="creator-content-list creator-schedules">{schedules.map(schedule => (
                <li key={schedule.id}>
                  <span className="creator-content-icon" aria-hidden="true">◷</span>
                  <div className="creator-content-copy">
                    <strong>{drafts.find(item => item.id === schedule.draftId)?.caption || "Publicación"}</strong>
                    <small>{schedule.localScheduledAt.slice(0, 16).replace("T", " · ")} · {schedule.timezoneName}</small>
                    {schedule.lastErrorCode && schedule.state.includes("failed") && <small>La publicación no se completó. {schedule.retryable ? "Puedes solicitar un reintento." : "No admite otro intento."}</small>}
                  </div>
                  <span className={"creator-status creator-status-" + schedule.state}>{stateLabels[schedule.state]}</span>
                  <div className="creator-row-actions">
                    {schedule.state === "scheduled" && <button type="button" className="creator-link" disabled={locked} onClick={() => openSchedule({ schedule })}>Cambiar fecha</button>}
                    {(schedule.state === "scheduled" || schedule.state === "retryable_failed") && <button type="button" className="creator-link" disabled={locked} onClick={() => scheduleAction("cancel", schedule)}>Cancelar</button>}
                    {schedule.state === "retryable_failed" && schedule.retryable && <button type="button" className="creator-link" disabled={locked} onClick={() => scheduleAction("retry", schedule)}>Reintentar</button>}
                  </div>
                </li>
              ))}</ul>}
            {scheduleCursor && <button type="button" className="creator-link" disabled={loading} onClick={() => void refresh({ schedules: scheduleCursor })}>Ver más publicaciones</button>}
          </section>
        </div>
      </div>
      {editor && <div className="creator-modal">
        <section role="dialog" aria-modal="true" aria-labelledby="creator-schedule-title" className="creator-dialog">
          <h2 id="creator-schedule-title">{"draft" in editor ? "Programar publicación" : "Cambiar programación"}</h2>
          <form onSubmit={submitSchedule}>
            <label>Fecha y hora<input autoFocus type="datetime-local" required value={localTime} disabled={locked} onChange={event => setLocalTime(event.target.value)} /></label>
            <label>Zona horaria<input list="creator-zones" required value={zone} disabled={locked} onChange={event => setZone(event.target.value)} /></label>
            <datalist id="creator-zones">{[...new Set([defaultZone(), "UTC", "America/New_York", "America/Chicago", "America/Los_Angeles", "America/Mexico_City", "America/Bogota", "America/Argentina/Buenos_Aires", "Europe/Madrid"])].map(item => <option key={item} value={item} />)}</datalist>
            <label>Desfase UTC en minutos (opcional)<input type="number" min={-840} max={840} value={offset} disabled={locked} onChange={event => setOffset(event.target.value)} placeholder="Ej.: -300" /><small>Indícalo si la zona tiene dos horas posibles al cambiar el horario de verano.</small></label>
            {actionError && <p role="alert" className="creator-error">{actionError}</p>}
            <div className="creator-dialog-actions">
              {pending && !busy ? <button type="button" className="creator-primary" onClick={() => void runAttempt(pending)}>Reintentar misma acción</button> : <>
                <button type="button" className="creator-secondary" disabled={locked} onClick={() => setEditor(null)}>Cerrar</button>
                <button type="submit" className="creator-primary" disabled={locked}>{busy ? "Guardando…" : "Confirmar fecha"}</button>
              </>}
            </div>
          </form>
        </section>
      </div>}
    </main>
  );
}

export function CreatorStudio({ gateway, reelGateway, client = supabase }: {
  reelGateway?: CreatorReelGateway;
  gateway?: CreatorGateway;
  client?: BusinessSupabaseClient;
}) {
  const resolvedGateway = useMemo(() => gateway ?? createCreatorGateway(client), [gateway, client]);
  const resolvedReelGateway = useMemo(() => reelGateway ?? createCreatorReelGateway(client, resolvedGateway), [reelGateway, client, resolvedGateway]);
  const previousOwner = useRef<string | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    let authEvent = false;
    let version = 0;
    async function acceptSession(next: Session | null) {
      const currentVersion = ++version;
      const owner = next?.user.id ?? null;
      const prior = previousOwner.current;
      if (prior && prior !== owner) {
        setSession(null);
        setLoading(true);
        try {
          await resolvedReelGateway.purgeOwner(prior);
        } catch {
          if (active && currentVersion === version) {
            setError(true);
            setLoading(false);
          }
          return;
        }
      }
      if (!active || currentVersion !== version) return;
      previousOwner.current = owner;
      setSession(next);
      setError(false);
      setLoading(false);
    }
    const { data: { subscription } } = client.auth.onAuthStateChange((_event, next) => {
      if (!active) return;
      authEvent = true;
      void acceptSession(next);
    });
    void client.auth.getSession().then(({ data, error: failure }) => {
      if (!active || authEvent) return;
      if (failure) {
        setError(true);
        setLoading(false);
      } else void acceptSession(data.session);
    }).catch(() => {
      if (!active || authEvent) return;
      setError(true);
      setLoading(false);
    });
    return () => { active = false; subscription.unsubscribe(); };
  }, [client, attempt, resolvedReelGateway]);

  if (loading) return <main className="creator-studio creator-state"><Brand /><p role="status">Cargando tu estudio…</p></main>;
  if (error) return <main className="creator-studio creator-state"><Brand /><p role="alert">No pudimos verificar tu sesión.</p><button className="creator-primary" type="button" onClick={() => { setLoading(true); setAttempt(value => value + 1); }}>Reintentar</button></main>;
  if (!session) return <CreatorLogin client={client} />;
  return <StudioWorkspace key={session.user.id} session={session} client={client} gateway={resolvedGateway} reelGateway={resolvedReelGateway} />;
}
