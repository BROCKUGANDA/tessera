export function shouldBootstrapPlatformAdmin(
  email: string | null | undefined,
  emailVerified: boolean,
  configuredEmail = process.env['PLATFORM_ADMIN_EMAIL'],
): boolean {
  const candidateEmail = (email ?? '').trim().toLowerCase();
  const bootstrapEmail = (configuredEmail ?? '').trim().toLowerCase();
  return Boolean(candidateEmail && bootstrapEmail && emailVerified === true && candidateEmail === bootstrapEmail);
}
