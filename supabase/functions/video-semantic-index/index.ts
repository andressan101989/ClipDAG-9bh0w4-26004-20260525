/* eslint-disable import/no-unresolved */
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.106.1'
import { getObjectBytes, isR2Transient } from '../_shared/r2.ts'
import { streamCustomerCode } from '../_shared/stream.ts'
import { createPrivateStreamPlaybackGrant } from '../_shared/premiumStreamSecurity.ts'
import { createSemanticWorkerHandler } from './embeddingPipeline.mjs'

const handle = createSemanticWorkerHandler({
  serviceRoleKey: Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')?.trim() ?? '',
  supabaseUrl: Deno.env.get('SUPABASE_URL')?.trim() ?? '',
  cloudflareAccountId: Deno.env.get('CLOUDFLARE_ACCOUNT_ID')?.trim() ?? '',
  cloudflareApiToken: Deno.env.get('CLOUDFLARE_AI_TOKEN')?.trim() ?? '',
  createAdminClient: (url: string, key: string) => createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  }),
  fetchImpl: fetch,
  getObjectBytes,
  isR2Transient,
  streamCustomerCode,
  createPrivateStreamPlaybackGrant,
})

Deno.serve(handle)
