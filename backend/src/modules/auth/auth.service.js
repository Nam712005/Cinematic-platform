import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { withTransaction } from '../../config/db.js';
import { env } from '../../config/env.js';
import {
  generateRandomToken,
  getTokenExpirationDate,
  hashToken,
  signAccessToken,
  signRefreshToken,
  verifyRefreshToken,
} from '../../config/jwt.js';
import { isSmtpConfigured, sendMail } from '../../config/mail.js';
import { AppError } from '../../utils/AppError.js';
import * as authRepo from './auth.repository.js';

const BCRYPT_ROUNDS = 10;
const RESET_TOKEN_TTL_MINUTES = 15;
const REGISTER_OTP_TTL_MINUTES = 5;
const REGISTER_OTP_MAX_ATTEMPTS = 5;

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function hashEmailOtp(email, otpCode) {
  return hashToken(`${String(email).trim().toLowerCase()}:${String(otpCode).trim()}`);
}

function formatUserSummary(user, activeSubscription = null) {
  return {
    id: user.id,
    uid_code: `UID-${String(user.id).padStart(5, '0')}`,
    username: user.username,
    email: user.email,
    full_name: user.full_name,
    phone_number: user.phone_number,
    avatar: user.avatar,
    role: user.role_code,
    role_name: user.role_name,
    password_changed_at: user.password_changed_at,
    created_at: user.created_at,
    is_premium: Boolean(activeSubscription),
    active_subscription: activeSubscription,
  };
}

export async function sendRegisterOtp({ full_name, email, username }) {
  if (!isSmtpConfigured()) {
    throw new AppError(
      503,
      'SMTP_NOT_CONFIGURED',
      'Hệ thống gửi email xác thực chưa được cấu hình SMTP. Vui lòng liên hệ quản trị viên.'
    );
  }

  const normalizedEmail = email.trim().toLowerCase();
  const existing = await authRepo.findUserByEmailOrUsername(normalizedEmail, username);
  if (existing) {
    if (existing.email.toLowerCase() === normalizedEmail) {
      throw new AppError(409, 'EMAIL_ALREADY_EXISTS', 'Địa chỉ email này đã được sử dụng.');
    }
    throw new AppError(409, 'USERNAME_ALREADY_EXISTS', 'Tên đăng nhập này đã tồn tại.');
  }

  const otpCode = String(crypto.randomInt(100000, 1000000));
  const otpHash = hashEmailOtp(normalizedEmail, otpCode);
  const expiresAt = new Date(Date.now() + REGISTER_OTP_TTL_MINUTES * 60 * 1000);

  await withTransaction(async (conn) => {
    await authRepo.invalidateOldEmailOtps(conn, normalizedEmail);
    await authRepo.insertEmailOtp(conn, {
      email: normalizedEmail,
      otpHash,
      expiresAt,
    });
  });

  await sendMail({
    to: normalizedEmail,
    subject: `[CINEMATIC] Mã xác thực đăng ký tài khoản: ${otpCode}`,
    text: `Xin chào ${full_name},\n\nMã xác thực OTP đăng ký tài khoản CINEMATIC của bạn là: ${otpCode}\nMã có hiệu lực trong vòng ${REGISTER_OTP_TTL_MINUTES} phút.\n\nVui lòng không chia sẻ mã này cho bất kỳ ai.`,
    html: `
      <div style="margin:0;padding:24px 12px;background-color:#f8fafc;font-family:'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#0f172a;">
        <div style="max-width:540px;margin:0 auto;background-color:#ffffff;border:1px solid #e2e8f0;border-radius:16px;overflow:hidden;box-shadow:0 4px 20px rgba(15,23,42,0.06);">
          <div style="background:linear-gradient(135deg,#0f172a 0%,#1e1b2e 100%);padding:24px;text-align:center;border-bottom:3px solid #E50914;">
            <div style="font-size:22px;font-weight:900;letter-spacing:2px;color:#E50914;">CINEMATIC</div>
            <div style="margin-top:6px;font-size:12px;font-weight:700;color:#F59E0B;text-transform:uppercase;letter-spacing:1px;">
              Xác Thực Email Đăng Ký
            </div>
          </div>
          <div style="padding:28px 24px;">
            <p style="margin:0 0 12px;font-size:15px;line-height:1.6;">
              Xin chào <strong>${escapeHtml(full_name)}</strong>,
            </p>
            <p style="margin:0 0 20px;font-size:14px;line-height:1.6;color:#475569;">
              Vui lòng nhập mã xác thực OTP gồm 6 chữ số bên dưới để hoàn tất đăng ký tài khoản tại <strong>CINEMATIC</strong>:
            </p>
            <div style="margin:20px 0;padding:18px;text-align:center;background-color:#f8fafc;border:1px dashed #cbd5e1;border-radius:12px;">
              <span style="font-size:32px;font-weight:900;letter-spacing:10px;font-family:monospace;color:#E50914;">${otpCode}</span>
            </div>
            <p style="margin:0;font-size:13px;line-height:1.6;color:#64748b;">
              Mã OTP có hiệu lực trong vòng <strong>${REGISTER_OTP_TTL_MINUTES} phút</strong>. Nếu bạn không thực hiện đăng ký này, vui lòng bỏ qua email.
            </p>
          </div>
        </div>
      </div>
    `,
  });

  return {
    email: normalizedEmail,
    expires_in_seconds: REGISTER_OTP_TTL_MINUTES * 60,
  };
}

export async function register({ full_name, email, username, password, otp_code }) {
  const normalizedEmail = email.trim().toLowerCase();
  const existing = await authRepo.findUserByEmailOrUsername(normalizedEmail, username);
  if (existing) {
    if (existing.email.toLowerCase() === normalizedEmail) {
      throw new AppError(409, 'EMAIL_ALREADY_EXISTS', 'Địa chỉ email này đã được sử dụng.');
    }
    throw new AppError(409, 'USERNAME_ALREADY_EXISTS', 'Tên đăng nhập này đã tồn tại.');
  }

  const otpRecord = await authRepo.findLatestValidEmailOtp(normalizedEmail);
  if (!otpRecord) {
    throw new AppError(
      400,
      'INVALID_OR_EXPIRED_OTP',
      'Mã xác thực OTP đã hết hạn hoặc không tồn tại. Vui lòng yêu cầu gửi mã mới.'
    );
  }

  if (otpRecord.attempts >= REGISTER_OTP_MAX_ATTEMPTS) {
    await authRepo.markEmailOtpUsed(null, otpRecord.id);
    throw new AppError(
      400,
      'OTP_TOO_MANY_ATTEMPTS',
      'Bạn đã nhập sai mã OTP quá 5 lần. Vui lòng yêu cầu gửi lại mã mới.'
    );
  }

  const incomingHash = hashEmailOtp(normalizedEmail, otp_code);
  if (incomingHash !== otpRecord.otp_hash) {
    await authRepo.incrementEmailOtpAttempts(otpRecord.id);
    throw new AppError(400, 'INVALID_OTP', 'Mã xác thực OTP không chính xác. Vui lòng kiểm tra lại email.');
  }

  const memberRole = await authRepo.findRoleByCode('MEMBER');
  if (!memberRole) {
    throw new AppError(500, 'ROLE_NOT_FOUND', 'Chưa khởi tạo vai trò MEMBER trong hệ thống.');
  }

  const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);

  const userId = await withTransaction(async (conn) => {
    await authRepo.markEmailOtpUsed(conn, otpRecord.id);

    const insertedId = await authRepo.createUser(conn, {
      roleId: memberRole.id,
      username,
      email: normalizedEmail,
      passwordHash,
      fullName: full_name,
      isEmailVerified: 1,
    });

    await authRepo.insertActivityLog(conn, {
      userId: insertedId,
      actorLabel: normalizedEmail,
      actionType: 'USER_REGISTER',
      description: 'Người dùng mới đăng ký tài khoản (đã xác thực email OTP)',
      status: 'Thành công',
    });

    return insertedId;
  });

  const createdUser = await authRepo.findUserByIdWithRole(userId);
  return {
    user: formatUserSummary(createdUser, null),
  };
}

export async function login({ identifier, password, remember_me = false, userAgent, ipAddress }) {
  const user = await authRepo.findUserForLogin(identifier);
  if (!user) {
    throw new AppError(401, 'INVALID_CREDENTIALS', 'Email/tên đăng nhập hoặc mật khẩu không chính xác.');
  }

  const isPasswordMatch = await bcrypt.compare(password, user.password);
  if (!isPasswordMatch) {
    throw new AppError(401, 'INVALID_CREDENTIALS', 'Email/tên đăng nhập hoặc mật khẩu không chính xác.');
  }

  if (user.status !== 1) {
    throw new AppError(403, 'ACCOUNT_LOCKED', 'Tài khoản của bạn đã bị khóa. Vui lòng liên hệ quản trị viên.');
  }

  const accessToken = signAccessToken({ sub: user.id, role: user.role_code });
  const refreshToken = signRefreshToken(
    { sub: user.id, role: user.role_code },
    { rememberMe: remember_me }
  );

  await authRepo.insertRefreshToken(null, {
    userId: user.id,
    tokenHash: hashToken(refreshToken),
    rememberMe: remember_me,
    userAgent,
    ipAddress,
    expiresAt: getTokenExpirationDate(refreshToken),
  });

  const activeSubscription = await authRepo.findActiveSubscription(user.id);
  const redirectTo = user.role_code === 'ADMIN' ? '/admin/dashboard' : '/';

  return {
    access_token: accessToken,
    refresh_token: refreshToken,
    redirect_to: redirectTo,
    user: formatUserSummary(user, activeSubscription),
  };
}

export async function refresh({ refresh_token, userAgent, ipAddress }) {
  let decoded;
  try {
    decoded = verifyRefreshToken(refresh_token);
  } catch {
    throw new AppError(401, 'INVALID_REFRESH_TOKEN', 'Refresh token không hợp lệ hoặc đã hết hạn.');
  }

  const tokenHash = hashToken(refresh_token);
  const storedToken = await authRepo.findValidRefreshToken(tokenHash);
  if (!storedToken || storedToken.user_id !== decoded.sub) {
    throw new AppError(401, 'REFRESH_TOKEN_REVOKED', 'Phiên đăng nhập không hợp lệ hoặc đã bị thu hồi.');
  }

  const user = await authRepo.findUserByIdWithRole(storedToken.user_id);
  if (!user) {
    throw new AppError(401, 'UNAUTHORIZED', 'Tài khoản không tồn tại.');
  }
  if (user.status !== 1) {
    throw new AppError(403, 'ACCOUNT_LOCKED', 'Tài khoản của bạn đã bị khóa.');
  }

  const rememberMe = Boolean(storedToken.remember_me);
  const newAccessToken = signAccessToken({ sub: user.id, role: user.role_code });
  const newRefreshToken = signRefreshToken(
    { sub: user.id, role: user.role_code },
    { rememberMe }
  );

  await withTransaction(async (conn) => {
    await authRepo.revokeRefreshTokenById(conn, storedToken.id);
    await authRepo.insertRefreshToken(conn, {
      userId: user.id,
      tokenHash: hashToken(newRefreshToken),
      rememberMe,
      userAgent,
      ipAddress,
      expiresAt: getTokenExpirationDate(newRefreshToken),
    });
  });

  return {
    access_token: newAccessToken,
    refresh_token: newRefreshToken,
  };
}

export async function logout({ refresh_token }) {
  await authRepo.revokeRefreshTokenByHash(hashToken(refresh_token));
  return { logged_out: true };
}

export async function forgotPassword({ email }) {
  if (!isSmtpConfigured()) {
    throw new AppError(
      503,
      'SMTP_NOT_CONFIGURED',
      'Hệ thống gửi email chưa được cấu hình SMTP. Vui lòng liên hệ quản trị viên.'
    );
  }

  const neutralResponse = {
    message:
      'Nếu địa chỉ email tồn tại trong hệ thống, hướng dẫn đặt lại mật khẩu đã được gửi đến hộp thư của bạn.',
  };

  const user = await authRepo.findActiveUserByEmail(email);
  if (!user) {
    return neutralResponse;
  }

  const rawToken = generateRandomToken(32);
  const tokenHash = hashToken(rawToken);
  const expiresAt = new Date(Date.now() + RESET_TOKEN_TTL_MINUTES * 60 * 1000);

  await withTransaction(async (conn) => {
    await authRepo.invalidateOldPasswordResetTokens(conn, user.id);
    await authRepo.insertPasswordResetToken(conn, {
      userId: user.id,
      tokenHash,
      expiresAt,
    });
  });

  const resetUrl = `${env.clientUrl.replace(/\/$/, '')}/reset-password?token=${encodeURIComponent(rawToken)}`;

  await sendMail({
    to: user.email,
    subject: '[CINEMATIC] Yêu cầu đặt lại mật khẩu tài khoản',
    text: `Xin chào ${user.full_name || user.username},\n\nBạn vừa yêu cầu đặt lại mật khẩu tại CINEMATIC.\nVui lòng truy cập liên kết sau trong vòng ${RESET_TOKEN_TTL_MINUTES} phút:\n${resetUrl}\n\nNếu bạn không thực hiện yêu cầu này, hãy bỏ qua email này.`,
    html: `
      <div style="font-family: Arial, sans-serif; max-width: 560px; margin: 0 auto; color: #1f2937;">
        <h2 style="color: #111827;">CINEMATIC — Đặt lại mật khẩu</h2>
        <p>Xin chào <strong>${user.full_name || user.username}</strong>,</p>
        <p>Chúng tôi nhận được yêu cầu đặt lại mật khẩu cho tài khoản của bạn. Nhấn vào nút bên dưới để tạo mật khẩu mới (liên kết có hiệu lực trong <strong>${RESET_TOKEN_TTL_MINUTES} phút</strong> và chỉ sử dụng 1 lần):</p>
        <p style="margin: 24px 0;">
          <a href="${resetUrl}" style="background-color: #111827; color: #ffffff; padding: 12px 24px; text-decoration: none; border-radius: 6px; display: inline-block;">
            Đặt lại mật khẩu
          </a>
        </p>
        <p style="font-size: 13px; color: #6b7280;">Nếu nút không hoạt động, hãy sao chép liên kết sau vào trình duyệt:<br/>${resetUrl}</p>
        <p style="font-size: 13px; color: #6b7280;">Nếu bạn không gửi yêu cầu này, vui lòng bỏ qua email này.</p>
      </div>
    `,
  });

  return neutralResponse;
}

export async function resetPassword({ token, new_password }) {
  const tokenHash = hashToken(token);
  const resetRecord = await authRepo.findValidPasswordResetToken(tokenHash);
  if (!resetRecord) {
    throw new AppError(
      400,
      'INVALID_OR_EXPIRED_TOKEN',
      'Liên kết đặt lại mật khẩu không hợp lệ, đã được sử dụng hoặc đã hết hạn.'
    );
  }

  const user = await authRepo.findUserByIdWithRole(resetRecord.user_id);
  if (!user || user.status !== 1) {
    throw new AppError(400, 'ACCOUNT_UNAVAILABLE', 'Tài khoản không tồn tại hoặc đã bị khóa.');
  }

  const passwordHash = await bcrypt.hash(new_password, BCRYPT_ROUNDS);

  await withTransaction(async (conn) => {
    await authRepo.updateUserPassword(conn, user.id, passwordHash);
    await authRepo.markPasswordResetTokenUsed(conn, resetRecord.id);
    await authRepo.revokeAllUserRefreshTokens(conn, user.id);
    await authRepo.insertActivityLog(conn, {
      userId: user.id,
      actorLabel: user.email,
      actionType: 'PASSWORD_RESET',
      description: 'Người dùng đặt lại mật khẩu qua liên kết email',
      status: 'Thành công',
    });
  });

  return { reset: true };
}
