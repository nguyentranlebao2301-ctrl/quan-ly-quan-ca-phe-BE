export const STAFF_ROLES = new Set(['Admin', 'Employee']);

export function parsePositiveInt(value) {
  if (typeof value === 'number') {
    return Number.isInteger(value) && value > 0 ? value : null;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!/^[1-9]\d*$/.test(trimmed)) return null;
    const parsed = Number(trimmed);
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
  }
  return null;
}

export function isStaffUser(user) {
  return Boolean(user && STAFF_ROLES.has(user.vai_tro));
}

export function isOrderOwner({ user = null, guestSessionId = null } = {}, hoaDon) {
  if (!hoaDon) return false;

  const isOwnerByUser = Boolean(
    user &&
      hoaDon.ma_nguoi_dung != null &&
      Number(hoaDon.ma_nguoi_dung) === Number(user.ma_nguoi_dung)
  );
  const isOwnerByGuest = Boolean(
    guestSessionId &&
      hoaDon.guest_session_id &&
      String(hoaDon.guest_session_id) === String(guestSessionId)
  );

  return isOwnerByUser || isOwnerByGuest;
}

export function canAccessOrder(reqOrContext, hoaDon) {
  if (!reqOrContext || !hoaDon) return false;

  const user = reqOrContext.user || null;
  const rawGuestId =
    reqOrContext.guestSessionId ?? reqOrContext.headers?.['x-guest-session'] ?? null;
  const guestSessionId =
    typeof rawGuestId === 'string' && rawGuestId.trim() ? rawGuestId.trim() : null;

  return isStaffUser(user) || isOrderOwner({ user, guestSessionId }, hoaDon);
}
