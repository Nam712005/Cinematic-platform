import { env } from '../../config/env.js';
import { isSmtpConfigured, sendMail } from '../../config/mail.js';

const PAYMENT_METHOD_LABELS = {
  ZALOPAY: 'ZaloPay QR',
  MOMO: 'Ví MoMo QR',
  BANK_TRANSFER: 'Chuyển khoản ngân hàng',
};

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatVnd(amount) {
  return `${Number(amount || 0).toLocaleString('vi-VN')}đ`;
}

function formatDateTimeVN(value, { withTime = true } = {}) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString('vi-VN', {
    timeZone: 'Asia/Ho_Chi_Minh',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    ...(withTime ? { hour: '2-digit', minute: '2-digit', second: '2-digit' } : {}),
  });
}

/**
 * Send a formatted Premium payment invoice email to the user's registered email.
 * Never throws to callers if wrapped or handled asynchronously.
 */
export async function sendPaymentInvoiceEmail(orderDetail) {
  if (!orderDetail?.user_email) {
    return { sent: false, reason: 'MISSING_RECIPIENT' };
  }
  if (!isSmtpConfigured()) {
    console.warn('[InvoiceMailer] SMTP is not configured; skipped invoice email for', orderDetail.order_code);
    return { sent: false, reason: 'SMTP_NOT_CONFIGURED' };
  }

  const recipientName = orderDetail.user_full_name || orderDetail.user_email;
  const orderCode = orderDetail.order_code || '';
  const transactionNo = orderDetail.transaction_no || '';
  const planName = orderDetail.plan_name || 'Gói Premium';
  const durationDays = Number(orderDetail.duration_days || 0);
  const finalAmount = formatVnd(orderDetail.final_amount ?? orderDetail.paid_amount ?? orderDetail.item_price);
  const methodLabel =
    PAYMENT_METHOD_LABELS[orderDetail.payment_method || orderDetail.provider] ||
    orderDetail.payment_method ||
    'Thanh toán QR';
  const paidAtText = formatDateTimeVN(orderDetail.paid_at || orderDetail.created_at, { withTime: true });
  const startDateText = formatDateTimeVN(orderDetail.start_date, { withTime: false });
  const endDateText = formatDateTimeVN(orderDetail.end_date, { withTime: false });
  const clientUrl = (env.clientOrigin || 'http://localhost:5173').replace(/\/+$/, '');
  const resultUrl = `${clientUrl}/payment-result/${encodeURIComponent(orderCode)}`;

  const subject = `[CINEMATIC] Hóa đơn thanh toán gói Premium #${orderCode}`;

  const text = [
    `Xin chào ${recipientName},`,
    '',
    'Cảm ơn bạn đã nâng cấp tài khoản Premium tại CINEMATIC. Dưới đây là hóa đơn giao dịch của bạn:',
    `- Mã đơn hàng: ${orderCode}`,
    `- Mã giao dịch: ${transactionNo}`,
    `- Gói dịch vụ: ${planName} (${durationDays} ngày)`,
    `- Phương thức thanh toán: ${methodLabel}`,
    `- Trạng thái: Đã thanh toán thành công`,
    `- Thời gian thanh toán: ${paidAtText}`,
    `- Thời hạn hiệu lực: ${startDateText} -> ${endDateText}`,
    `- Tổng thanh toán: ${finalAmount}`,
    '',
    `Xem lại hóa đơn trực tuyến: ${resultUrl}`,
    '',
    'Chúc bạn có những phút giây xem phim tuyệt vời cùng CINEMATIC!',
  ].join('\n');

  const html = `
    <div style="margin:0;padding:24px 12px;background-color:#f8fafc;font-family:'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#0f172a;">
      <div style="max-width:600px;margin:0 auto;background-color:#ffffff;border:1px solid #e2e8f0;border-radius:16px;overflow:hidden;box-shadow:0 4px 20px rgba(15,23,42,0.06);">
        <div style="background:linear-gradient(135deg,#0f172a 0%,#1e1b2e 100%);padding:28px 24px;text-align:center;border-bottom:3px solid #E50914;">
          <div style="font-size:24px;font-weight:900;letter-spacing:2px;color:#E50914;">CINEMATIC</div>
          <div style="margin-top:6px;font-size:13px;font-weight:700;color:#F59E0B;text-transform:uppercase;letter-spacing:1px;">
            Hóa Đơn Thanh Toán Gói Premium
          </div>
        </div>

        <div style="padding:28px 24px;">
          <p style="margin:0 0 12px;font-size:15px;line-height:1.6;">
            Xin chào <strong>${escapeHtml(recipientName)}</strong>,
          </p>
          <p style="margin:0 0 20px;font-size:14px;line-height:1.6;color:#475569;">
            Cảm ơn bạn đã đăng ký gói thành viên Premium tại <strong>CINEMATIC</strong>. Giao dịch của bạn đã được xác nhận và tài khoản Premium đã được kích hoạt thành công.
          </p>

          <div style="background-color:#f8fafc;border:1px solid #e2e8f0;border-radius:12px;padding:18px 20px;margin-bottom:22px;">
            <table style="width:100%;border-collapse:collapse;font-size:13px;">
              <tr>
                <td style="padding:7px 0;color:#64748b;">Mã đơn hàng</td>
                <td style="padding:7px 0;text-align:right;font-weight:700;font-family:monospace;color:#0f172a;">${escapeHtml(orderCode)}</td>
              </tr>
              <tr>
                <td style="padding:7px 0;color:#64748b;">Mã giao dịch</td>
                <td style="padding:7px 0;text-align:right;font-weight:600;font-family:monospace;color:#334155;">${escapeHtml(transactionNo)}</td>
              </tr>
              <tr>
                <td style="padding:7px 0;color:#64748b;">Gói dịch vụ</td>
                <td style="padding:7px 0;text-align:right;font-weight:700;color:#d97706;">${escapeHtml(planName)} (${durationDays} ngày)</td>
              </tr>
              <tr>
                <td style="padding:7px 0;color:#64748b;">Phương thức thanh toán</td>
                <td style="padding:7px 0;text-align:right;font-weight:600;color:#0f172a;">${escapeHtml(methodLabel)}</td>
              </tr>
              <tr>
                <td style="padding:7px 0;color:#64748b;">Trạng thái</td>
                <td style="padding:7px 0;text-align:right;font-weight:700;color:#16a34a;">Đã thanh toán thành công</td>
              </tr>
              <tr>
                <td style="padding:7px 0;color:#64748b;">Thời gian thanh toán</td>
                <td style="padding:7px 0;text-align:right;color:#334155;">${escapeHtml(paidAtText)}</td>
              </tr>
              <tr>
                <td style="padding:7px 0;color:#64748b;">Hiệu lực Premium</td>
                <td style="padding:7px 0;text-align:right;font-weight:600;color:#0f172a;">${escapeHtml(startDateText)} &rarr; ${escapeHtml(endDateText)}</td>
              </tr>
              <tr>
                <td colspan="2" style="padding-top:12px;border-top:1px solid #cbd5e1;"></td>
              </tr>
              <tr>
                <td style="padding:4px 0;font-size:15px;font-weight:800;color:#0f172a;">Tổng thanh toán</td>
                <td style="padding:4px 0;text-align:right;font-size:20px;font-weight:900;color:#E50914;">${escapeHtml(finalAmount)}</td>
              </tr>
            </table>
          </div>

          <div style="text-align:center;margin:24px 0 8px;">
            <a href="${escapeHtml(resultUrl)}" style="display:inline-block;background-color:#E50914;color:#ffffff;text-decoration:none;font-size:14px;font-weight:700;padding:12px 26px;border-radius:10px;">
              Xem chi tiết hóa đơn
            </a>
          </div>
        </div>

        <div style="background-color:#f1f5f9;padding:16px 24px;text-align:center;font-size:12px;color:#64748b;border-top:1px solid #e2e8f0;">
          Email này được gửi tự động từ hệ thống <strong>CINEMATIC</strong>. Nếu cần hỗ trợ, vui lòng liên hệ bộ phận CSKH của chúng tôi.
        </div>
      </div>
    </div>
  `;

  await sendMail({
    to: orderDetail.user_email,
    subject,
    html,
    text,
  });

  return { sent: true };
}
