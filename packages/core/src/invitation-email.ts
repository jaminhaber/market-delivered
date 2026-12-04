import { TRPCError } from '@trpc/server';
import { z } from 'zod';
import { createEmailSender, type EmailConfig } from './email.js';
import type { operations } from './operations.js';

export const invitationEmailInput = z.object({
  email: z.string().trim().email().max(254).toLowerCase(),
  role: z.enum(['customer', 'driver', 'network_admin']).default('customer'),
});

export async function sendInvitationEmail(
  ops: Pick<
    ReturnType<typeof operations>,
    'createInvitation' | 'revokeInvitation'
  >,
  network: { name: string; frontendOrigin: string | null },
  config: EmailConfig,
  input: z.output<typeof invitationEmailInput>,
) {
  if (!config.resendKey || !config.emailFrom)
    throw new TRPCError({
      code: 'PRECONDITION_FAILED',
      message:
        'Invitation email delivery requires RESEND_API_KEY and EMAIL_FROM. Configure email delivery before retrying.',
    });
  if (!network.frontendOrigin)
    throw new TRPCError({
      code: 'PRECONDITION_FAILED',
      message:
        'Configure the network frontend origin before sending invitations.',
    });

  const url = new URL('/account', network.frontendOrigin);
  const { token, id, expiresAt } = await ops.createInvitation(input);
  url.searchParams.set('invite', token);
  const role = input.role === 'network_admin' ? 'administrator' : input.role;
  try {
    await createEmailSender(config)(
      input.email,
      `You’re invited to ${network.name.replace(/[\r\n]/g, ' ')}`,
      url.href,
      `You’re invited to ${network.name} as a ${role}. Sign up within seven days using this email address: ${input.email}`,
    );
  } catch (cause) {
    await ops.revokeInvitation(id);
    throw new TRPCError({
      code: 'BAD_GATEWAY',
      message:
        'Invitation email delivery failed. The invitation has been revoked. Try sending a new invitation.',
      cause,
    });
  }
  return { id, ...input, expiresAt, emailStatus: 'accepted' as const };
}
