import { Resend } from 'resend';

export function createResendProvider(env = process.env) {
  const client = env.RESEND_API_KEY ? new Resend(env.RESEND_API_KEY) : null;
  return {
    async send(message, key) {
      if (!client || !env.RESEND_FROM_EMAIL) throw Object.assign(new Error('Email is not configured'), { retryable: false });
      const result = await client.emails.send({ ...message, from: env.RESEND_FROM_EMAIL, ...(env.RESEND_REPLY_TO ? { replyTo: env.RESEND_REPLY_TO } : {}) }, { idempotencyKey: key });
      if (result.error) throw Object.assign(new Error('Email provider rejected the request'), { retryable: ['rate_limit_exceeded', 'application_error', 'internal_server_error'].includes(result.error.name) });
      if (!result.data?.id) throw new Error('Email delivery outcome is unknown');
      return { id: result.data.id };
    },
    verify(payload, headers) {
      if (!client || !env.RESEND_WEBHOOK_SECRET) throw new Error('Email webhook is not configured');
      return client.webhooks.verify({ payload, headers, webhookSecret: env.RESEND_WEBHOOK_SECRET });
    },
  };
}
