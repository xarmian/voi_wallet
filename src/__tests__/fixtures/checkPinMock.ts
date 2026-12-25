/**
 * `checkPin` for a mocked AccountSecureStorage: the mock's own `verifyPin`
 * answer, in checkPin's words. For `unreadable`, spy on `checkPin` instead.
 */
export async function checkPinMock(
  this: { verifyPin: (secret: string) => Promise<boolean> },
  secret: string
): Promise<'verified' | 'refused'> {
  return (await this.verifyPin(secret)) ? 'verified' : 'refused';
}
