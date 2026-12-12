import nodemailer from 'nodemailer';
import { env } from './env.js';

let transporter = null;

export function isWebhookMailConfigured() {
  return Boolean(env.smtp.webhookUrl);
}

export function isSmtpConfigured() {
  return (
    isWebhookMailConfigured() ||
    Boolean(env.smtp.host && env.smtp.user && env.smtp.pass)
  );
}

export function getMailTransporter() {
  if (!Boolean(env.smtp.host && env.smtp.user && env.smtp.pass)) {
    return null;
  }

  if (!transporter) {
    transporter = nodemailer.createTransport({
      host: env.smtp.host,
      port: env.smtp.port,
      secure: env.smtp.secure,
      connectionTimeout: 10000,
      greetingTimeout: 10000,
      socketTimeout: 10000,
      auth: {
        user: env.smtp.user,
        pass: env.smtp.pass,
      },
    });
  }

  return transporter;
}

export async function verifySmtpConnection() {
  if (isWebhookMailConfigured()) {
    return { configured: true, verified: true, provider: 'webhook-https' };
  }
  const client = getMailTransporter();
  if (!client) {
    return { configured: false, verified: false };
  }
  await client.verify();
  return { configured: true, verified: true, provider: 'smtp' };
}

async function sendViaWebhook({ to, subject, html, text }) {
  const recipient = Array.isArray(to) ? to.join(',') : String(to).trim();
  const response = await fetch(env.smtp.webhookUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    redirect: 'follow',
    body: JSON.stringify({
      secret: env.smtp.webhookSecret || '',
      to: recipient,
      subject,
      html: html || '',
      text: text || '',
      fromName: env.smtp.fromName || 'CINEMATIC',
    }),
    signal: AbortSignal.timeout(20000),
  });

  const rawText = await response.text().catch(() => '');
  if (!response.ok) {
    throw new Error(`Mail webhook error (${response.status}): ${rawText || response.statusText}`);
  }
  try {
    const parsed = JSON.parse(rawText);
    if (parsed && parsed.ok === false) {
      throw new Error(`Mail webhook rejected: ${parsed.error || 'Unknown error'}`);
    }
    return parsed;
  } catch (err) {
    if (err.message.startsWith('Mail webhook rejected')) throw err;
    return { ok: true };
  }
}

export async function sendMail({ to, subject, html, text }) {
  if (isWebhookMailConfigured()) {
    return sendViaWebhook({ to, subject, html, text });
  }

  const client = getMailTransporter();
  if (!client) {
    throw new Error('Mail service is not configured. Please set MAIL_WEBHOOK_URL or SMTP_* in backend/.env.');
  }

  return client.sendMail({
    from: `"${env.smtp.fromName}" <${env.smtp.fromEmail}>`,
    to,
    subject,
    html,
    text,
  });
}
