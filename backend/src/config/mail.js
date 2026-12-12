import nodemailer from 'nodemailer';
import { env } from './env.js';

let transporter = null;

export function isBrevoConfigured() {
  return Boolean(env.smtp.brevoApiKey);
}

export function isSmtpConfigured() {
  return isBrevoConfigured() || Boolean(env.smtp.host && env.smtp.user && env.smtp.pass);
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
  if (isBrevoConfigured()) {
    return { configured: true, verified: true, provider: 'brevo-https' };
  }
  const client = getMailTransporter();
  if (!client) {
    return { configured: false, verified: false };
  }
  await client.verify();
  return { configured: true, verified: true, provider: 'smtp' };
}

async function sendViaBrevo({ to, subject, html, text }) {
  const recipients = Array.isArray(to)
    ? to.map((email) => ({ email: String(email).trim() }))
    : [{ email: String(to).trim() }];

  const payload = {
    sender: {
      name: env.smtp.fromName || 'CINEMATIC',
      email: env.smtp.fromEmail || env.smtp.user,
    },
    to: recipients,
    subject,
    ...(html ? { htmlContent: html } : {}),
    ...(text ? { textContent: text } : {}),
  };

  const response = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
      'api-key': env.smtp.brevoApiKey,
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(15000),
  });

  if (!response.ok) {
    const errText = await response.text().catch(() => '');
    throw new Error(`Brevo API error (${response.status}): ${errText || response.statusText}`);
  }

  return response.json().catch(() => ({ ok: true }));
}

export async function sendMail({ to, subject, html, text }) {
  if (isBrevoConfigured()) {
    return sendViaBrevo({ to, subject, html, text });
  }

  const client = getMailTransporter();
  if (!client) {
    throw new Error('Mail service is not configured. Please set BREVO_API_KEY or SMTP_* in backend/.env.');
  }

  return client.sendMail({
    from: `"${env.smtp.fromName}" <${env.smtp.fromEmail}>`,
    to,
    subject,
    html,
    text,
  });
}
