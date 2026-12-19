import { Router } from 'express';
import { query } from '../db/pool.js';

const router = Router();

async function buildSmartFallback(message, mons, coupons) {
  const msg = message.toLowerCase();

  // Tìm trực tiếp các món khớp từ khóa trong menu thật trên Neon
  const matched = mons.filter((m) =>
    m.ten_mon
      .toLowerCase()
      .split(' ')
      .some((word) => word.length >= 3 && msg.includes(word))
  );

  if (matched.length > 0) {
    const list = matched
      .slice(0, 4)
      .map((m) => `• **${m.ten_mon}** — ${Number(m.gia).toLocaleString('vi-VN')}đ (${m.mo_ta || 'Thơm ngon chuẩn vị Aura'})`)
      .join('\n');
    return `Aura tìm thấy các món phù hợp cho bạn nè:\n${list}\n\nBạn có thể tùy chọn Size (S/M/L), mức Đường/Đá và thêm Topping ngay trong mục Thực đơn nhé!`;
  }

  if (msg.includes('mã') || msg.includes('giảm giá') || msg.includes('voucher') || msg.includes('khuyến mãi')) {
    if (coupons.length > 0) {
      const list = coupons
        .map(
          (c) =>
            `• Mã **${c.code}**: ${c.mo_ta || (c.loai_giam_gia === 'PhanTram' ? `Giảm ${c.gia_tri}%` : `Giảm ${Number(c.gia_tri).toLocaleString('vi-VN')}đ`)}`
        )
        .join('\n');
      return `Hiện Aura Cafe đang có các mã ưu đãi siêu hời:\n${list}`;
    }
    return 'Hiện tại bạn có thể tích điểm thành viên để được giảm tự động lên tới 10% (hạng Kim Cương)!';
  }

  if (msg.includes('giá') || msg.includes('menu') || msg.includes('thực đơn') || msg.includes('bao nhiêu')) {
    const minP = Math.min(...mons.map((m) => Number(m.gia)));
    const maxP = Math.max(...mons.map((m) => Number(m.gia)));
    const top3 = mons
      .slice(0, 3)
      .map((m) => `${m.ten_mon} (${Number(m.gia).toLocaleString('vi-VN')}đ)`)
      .join(', ');
    return `Thực đơn Aura Cafe có ${mons.length} món, giá từ ${minP.toLocaleString('vi-VN')}đ đến ${maxP.toLocaleString('vi-VN')}đ. Nổi bật có: ${top3}. Bạn muốn uống Cà phê, Trà trái cây hay Matcha nào?`;
  }

  if (msg.includes('trà') || msg.includes('mát') || msg.includes('giải nhiệt')) {
    const teas = mons.filter((m) => m.ten_mon.toLowerCase().includes('trà'));
    if (teas.length > 0) {
      return `Trời nóng uống trà là nhất! Quán gợi ý bạn thử: ${teas
        .map((t) => `${t.ten_mon} (${Number(t.gia).toLocaleString('vi-VN')}đ)`)
        .join(', ')}.`;
    }
  }

  if (msg.includes('cà phê') || msg.includes('cafe') || msg.includes('tỉnh táo') || msg.includes('bạc xỉu')) {
    const coffees = mons.filter(
      (m) =>
        m.ten_mon.toLowerCase().includes('cà phê') ||
        m.ten_mon.toLowerCase().includes('bạc xỉu') ||
        m.ten_mon.toLowerCase().includes('latte') ||
        m.ten_mon.toLowerCase().includes('cold brew')
    );
    if (coffees.length > 0) {
      return `Cà phê rang mộc của Aura cực đậm vị! Bạn nên thử: ${coffees
        .slice(0, 3)
        .map((c) => `${c.ten_mon} (${Number(c.gia).toLocaleString('vi-VN')}đ)`)
        .join(', ')}.`;
    }
  }

  return `Chào bạn! Mình là trợ lý ảo **Aura Cafe** ☕ Bạn có thể hỏi mình về *thực đơn, giá món, gợi ý cà phê/trà trái cây, hoặc mã giảm giá* hôm nay nhé!`;
}

// POST /api/chatbot
router.post('/', async (req, res, next) => {
  try {
    const message = String(req.body.message || '').trim();
    if (!message) {
      return res.json({ reply: 'Chào bạn! Mình có thể tư vấn món gì cho bạn hôm nay?' });
    }

    const { rows: mons } = await query(
      'SELECT ten_mon, gia, mo_ta FROM mon WHERE trang_thai = TRUE ORDER BY ma_mon ASC'
    );
    const { rows: coupons } = await query(
      `SELECT code, mo_ta, loai_giam_gia, gia_tri FROM khuyen_mai WHERE is_active = TRUE AND so_luong > 0`
    );

    const apiKey = (process.env.GEMINI_API_KEY || '').trim();
    const looksLikeValidGeminiKey = apiKey.startsWith('AIza');

    if (looksLikeValidGeminiKey) {
      try {
        const menuContext = mons
          .map((m) => `${m.ten_mon} (${Number(m.gia).toLocaleString('vi-VN')}đ - ${m.mo_ta || ''})`)
          .join('; ');
        const couponContext = coupons.map((c) => `${c.code}: ${c.mo_ta}`).join('; ');

        const prompt = `Bạn là trợ lý ảo thân thiện của quán Aura Cafe.
Thực đơn hiện có: ${menuContext}.
Mã khuyến mãi đang áp dụng: ${couponContext || 'Chưa có'}.
Hãy trả lời khách hàng bằng tiếng Việt ngắn gọn, tự nhiên, lịch sự và gợi ý món phù hợp.
Khách hàng hỏi: ${message}`;

        const response = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${apiKey}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              contents: [{ parts: [{ text: prompt }] }],
            }),
          }
        );

        if (response.ok) {
          const data = await response.json();
          const text = data?.candidates?.[0]?.content?.parts?.[0]?.text;
          if (text) {
            return res.json({ reply: text, mode: 'gemini' });
          }
        }
      } catch {
        // Fall through to smart local fallback
      }
    }

    const reply = await buildSmartFallback(message, mons, coupons);
    res.json({ reply, mode: 'assistant' });
  } catch (err) {
    next(err);
  }
});

export default router;

