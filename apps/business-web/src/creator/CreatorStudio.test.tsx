import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup } from "@testing-library/react";
import type { Session } from "@supabase/supabase-js";
import type { CreatorGateway, PublicationDraft } from "./creatorApi";
import type { CreatorReelGateway } from "./creatorReelApi";
import type { BusinessSupabaseClient } from "../lib/supabase";
import { CreatorStudio } from "./CreatorStudio";

vi.mock("../lib/supabase", () => ({ supabase: {} }));

const author = { user: { id: "creator-a", email: "creator@example.test" } } as Session;
const draft: PublicationDraft = {
  id: "00000000-0000-4000-8000-000000000001",
  clientRequestId: "00000000-0000-4000-8000-000000000002",
  state: "draft",
  revision: 2,
  kind: "photo",
  assetIds: ["00000000-0000-4000-8000-000000000003"],
  caption: "Amanecer de prueba",
  composition: {},
  music: "Sin musica",
  createdAt: "2026-11-08T10:00:00Z",
  updatedAt: "2026-11-08T10:00:00Z",
  publishedPostId: null,
  publishedAt: null,
  deletedAt: null,
};

function setup(session: Session | null = author, uploadEnabled = false, scheduleEnabled = false, initialDrafts: PublicationDraft[] = [draft]) {
  const auth = {
    getSession: vi.fn().mockResolvedValue({ data: { session }, error: null }),
    onAuthStateChange: vi.fn(() => ({ data: { subscription: { unsubscribe: vi.fn() } } })),
    signInWithPassword: vi.fn(),
    signOut: vi.fn(),
  };
  const gateway = {
    listDrafts: vi.fn().mockResolvedValue({ items: initialDrafts, nextCursor: null }),
    listSchedules: vi.fn().mockResolvedValue({ items: [], nextCursor: null }),
    saveDraft: vi.fn().mockResolvedValue(draft),
    schedulePublicationDraft: vi.fn().mockResolvedValue({}),
    reschedulePublication: vi.fn(),
    cancelPublicationSchedule: vi.fn(),
    retryPublicationSchedule: vi.fn(),
  };
  const reelGateway = {
    capability: vi.fn().mockResolvedValue({ uploadEnabled, scheduleEnabled }),
    saveVideoDraft: vi.fn().mockResolvedValue({ ...draft, kind: "reel", videoStatus: "ready" }),
    purgeOwner: vi.fn().mockResolvedValue(undefined),
  };
  render(<CreatorStudio client={{ auth } as unknown as BusinessSupabaseClient} gateway={gateway as unknown as CreatorGateway} reelGateway={reelGateway as CreatorReelGateway} />);
  return { auth, gateway, reelGateway };
}

afterEach(cleanup);

describe("Creator Studio desktop", () => {
  it("requires the regular Nelyon account before loading any content", async () => {
    const { gateway } = setup(null);
    expect(await screen.findByRole("heading", { name: "Inicia sesión" })).toBeVisible();
    expect(gateway.listDrafts).not.toHaveBeenCalled();
    expect(gateway.listSchedules).not.toHaveBeenCalled();
  });

  it("does not pretend that video uploads or scheduling are active", async () => {
    const { gateway, reelGateway } = setup();
    await screen.findByText(draft.caption);
    await waitFor(() => expect(reelGateway.capability).toHaveBeenCalled());
    fireEvent.change(screen.getByLabelText("Seleccionar archivos multimedia"), {
      target: { files: [new File(["not-a-real-video"], "edicion.mp4", { type: "video/mp4" })] },
    });
    expect(await screen.findByText(/programación de video desde el estudio todavía no está habilitada/)).toBeVisible();
    expect(screen.getByRole("button", { name: "Guardar borrador" })).toBeDisabled();
    expect(gateway.saveDraft).not.toHaveBeenCalled();
  });

  it("uses private Reel drafts only when the server capability allows it", async () => {
    const { reelGateway, gateway } = setup(author, true);
    await screen.findByText(draft.caption);
    const file = new File(["video"], "edicion.mp4", { type: "video/mp4" });
    fireEvent.change(screen.getByLabelText("Seleccionar archivos multimedia"), { target: { files: [file] } });
    expect(await screen.findByText(/video se guardará como borrador privado/)).toBeVisible();
    expect(screen.getByRole("button", { name: "Guardar borrador" })).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/Descripción/), { target: { value: "Mi video editado" } });
    fireEvent.click(screen.getByRole("button", { name: "Guardar borrador" }));
    await screen.findByText("Borrador de Reel guardado de forma privada.");
    expect(reelGateway.saveVideoDraft).toHaveBeenCalledWith(expect.objectContaining({ file, clientRequestId: expect.any(String) }));
    expect(gateway.saveDraft).not.toHaveBeenCalled();
    expect(gateway.schedulePublicationDraft).not.toHaveBeenCalled();
  });

  it("resumes the same Reel command from its existing draft after returning to Studio", async () => {
    const reel: PublicationDraft = { ...draft, kind: "reel", videoStatus: "uploading", videoGeneration: 1 };
    const { reelGateway } = setup(author, true, false, [reel]);
    const resume = await screen.findByRole("button", { name: "Reanudar carga" });
    fireEvent.click(resume);
    const file = new File(["video"], "edicion.mp4", { type: "video/mp4" });
    fireEvent.change(screen.getByLabelText("Seleccionar archivos multimedia"), { target: { files: [file] } });
    expect(screen.getByLabelText(/Descripción/)).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Guardar borrador" }));
    await waitFor(() => expect(reelGateway.saveVideoDraft).toHaveBeenCalledWith(expect.objectContaining({ file, caption: reel.caption, clientRequestId: reel.clientRequestId })));
  });

  it("schedules a prepared Reel with the canonical draft revision when the server authorizes it", async () => {
    const reel: PublicationDraft = { ...draft, kind: "reel", videoStatus: "ready", videoGeneration: 1 };
    const { gateway } = setup(author, true, true, [reel]);
    const program = await screen.findByRole("button", { name: "Programar" });
    fireEvent.click(program);
    const editor = screen.getByRole("dialog", { name: "Programar publicación" });
    fireEvent.change(within(editor).getByLabelText("Fecha y hora"), { target: { value: "2027-02-03T09:30" } });
    fireEvent.change(within(editor).getByLabelText("Zona horaria"), { target: { value: "America/New_York" } });
    fireEvent.click(within(editor).getByRole("button", { name: "Confirmar fecha" }));
    await waitFor(() => expect(gateway.schedulePublicationDraft).toHaveBeenCalledWith(expect.objectContaining({ draftId: reel.id, expectedRevision: reel.revision, localScheduledAt: "2027-02-03T09:30", timezoneName: "America/New_York" })));
  });

  it("retries an uncertain upload with the same request ID, files and caption", async () => {
    const { gateway } = setup();
    await screen.findByText(draft.caption);
    gateway.saveDraft.mockRejectedValueOnce({ code: "unknown", outcomeKnown: false }).mockResolvedValueOnce(draft);
    const file = new File(["image"], "edicion.jpg", { type: "image/jpeg" });
    fireEvent.change(screen.getByLabelText("Seleccionar archivos multimedia"), {
      target: { files: [file] },
    });
    fireEvent.change(screen.getByLabelText("Descripción"), { target: { value: "Mi foto" } });
    fireEvent.click(screen.getByRole("button", { name: "Guardar borrador" }));
    await screen.findByRole("button", { name: "Reintentar misma acción" });
    expect(screen.getByLabelText("Descripción")).toBeDisabled();
    const first = gateway.saveDraft.mock.calls[0][0];
    fireEvent.click(screen.getByRole("button", { name: "Reintentar misma acción" }));
    await screen.findByText("Borrador guardado. Ya puedes programarlo.");
    const second = gateway.saveDraft.mock.calls[1][0];
    expect(second.clientRequestId).toEqual(first.clientRequestId);
    expect(second.files).toEqual(first.files);
    expect(second.caption).toEqual("Mi foto");
  });

  it("uses the owner draft revision, IANA zone and local wall-time to schedule", async () => {
    const { gateway } = setup();
    await screen.findByText(draft.caption);
    fireEvent.click(screen.getByRole("button", { name: "Programar" }));
    const editor = screen.getByRole("dialog", { name: "Programar publicación" });
    fireEvent.change(within(editor).getByLabelText("Fecha y hora"), { target: { value: "2027-02-03T09:30" } });
    fireEvent.change(within(editor).getByLabelText("Zona horaria"), { target: { value: "America/New_York" } });
    fireEvent.click(within(editor).getByRole("button", { name: "Confirmar fecha" }));
    await waitFor(() => expect(gateway.schedulePublicationDraft).toHaveBeenCalledWith(expect.objectContaining({
      draftId: draft.id,
      expectedRevision: draft.revision,
      localScheduledAt: "2027-02-03T09:30",
      timezoneName: "America/New_York",
      clientCommandId: expect.any(String),
      utcOffsetMinutes: null,
    })));
  });
});