import { getSupabaseClient } from '@/template';
import { createPublicationScheduleRpcService } from '@/shared/publication/scheduleRpc';
export { PublicationScheduleError } from '@/shared/publication/scheduleRpc';
export type { PublicationScheduleState, PublicationSchedule, PublicationSchedulePage, PublicationScheduleTime, PublicationScheduleCommand, SchedulePublicationDraftInput, ReschedulePublicationInput, ListPublicationSchedulesInput, PublicationScheduleErrorCode } from '@/shared/publication/scheduleRpc';

export const { schedulePublicationDraft, reschedulePublication, cancelPublicationSchedule, retryPublicationSchedule, listPublicationSchedules } = createPublicationScheduleRpcService(getSupabaseClient);
