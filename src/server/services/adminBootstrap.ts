export function shouldBootstrapPlatformAdmin(
  email: string | null | undefined,
  emailVerified: boolean,
  configuredEmail = process.env['PLATFORM_ADMIN_EMAIL'],
  isFirstAdmin = true,
): boolean {
  const candidateEmail = (email ?? '').trim().toLowerCase();
  const bootstrapEmail = (configuredEmail ?? '').trim().toLowerCase();
  return Boolean(
    isFirstAdmin &&
      candidateEmail &&
      bootstrapEmail &&
      emailVerified === true &&
      candidateEmail === bootstrapEmail,
  );
}
