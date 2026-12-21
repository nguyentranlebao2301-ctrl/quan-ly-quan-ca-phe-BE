import 'dotenv/config';

export const MIN_JWT_SECRET_LENGTH = 32;
export const LEGACY_FALLBACK_JWT_SECRET = 'aura-cafe-dev-fallback-secret-key';

export function validateEnv(rawEnv = process.env) {
  const errors = [];

  const databaseUrl = typeof rawEnv.DATABASE_URL === 'string' ? rawEnv.DATABASE_URL.trim() : '';
  if (!databaseUrl) {
    errors.push('Thiếu biến môi trường bắt buộc DATABASE_URL.');
  }

  const jwtSecret = typeof rawEnv.JWT_SECRET === 'string' ? rawEnv.JWT_SECRET.trim() : '';
  if (!jwtSecret) {
    errors.push('Thiếu biến môi trường bắt buộc JWT_SECRET.');
  } else {
    if (jwtSecret.toLowerCase().includes('your-')) {
      errors.push(
        'JWT_SECRET không được dùng giá trị mẫu từ .env.example (chứa "your-"). Hãy sinh khóa thật bằng: openssl rand -hex 48'
      );
    }
    if (jwtSecret === LEGACY_FALLBACK_JWT_SECRET) {
      errors.push(
        'JWT_SECRET không được dùng khóa mặc định cũ đã công khai. Hãy sinh khóa mới bằng: openssl rand -hex 48'
      );
    }
    if (jwtSecret.length < MIN_JWT_SECRET_LENGTH) {
      errors.push(
        `JWT_SECRET phải dài ít nhất ${MIN_JWT_SECRET_LENGTH} ký tự (hiện tại: ${jwtSecret.length} ký tự). Hãy sinh khóa bằng: openssl rand -hex 48`
      );
    }
  }

  if (errors.length > 0) {
    throw new Error(errors.join('\n'));
  }

  return Object.freeze({
    NODE_ENV: rawEnv.NODE_ENV || 'development',
    PORT: Number(rawEnv.PORT) || 3000,
    DATABASE_URL: databaseUrl,
    JWT_SECRET: jwtSecret,
    CLIENT_URL: rawEnv.CLIENT_URL || '',
    GEMINI_API_KEY: (rawEnv.GEMINI_API_KEY || '').trim(),
    SEED_ADMIN_PASSWORD: rawEnv.SEED_ADMIN_PASSWORD || '',
  });
}

let loadedEnv;
try {
  loadedEnv = validateEnv(process.env);
} catch (err) {
  console.error('❌ Lỗi cấu hình biến môi trường (.env):');
  for (const line of err.message.split('\n')) {
    console.error(`   - ${line}`);
  }
  process.exit(1);
}

export const env = loadedEnv;
