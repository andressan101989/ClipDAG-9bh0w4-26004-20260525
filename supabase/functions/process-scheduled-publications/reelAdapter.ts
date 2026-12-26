/**
 * Test-injected contract for the unproven Stream visibility boundary.
 * Production does not construct this dependency in C2.
 */
export type ReelVisibilityAdapter = {
  mutateOnce(input: {
    operationId: string;
    providerReference: string;
    desiredRequireSignedUrls: false;
    signal: AbortSignal;
  }): Promise<void>;
  observeOnce(input: {
    operationId: string;
    providerReference: string;
    signal: AbortSignal;
  }): Promise<{ providerReference: string; requireSignedUrls: boolean }>;
};
