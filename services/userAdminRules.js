export function canChangeManagedUserRole({ actorId, targetId, targetRole, nextRole }) {
  if (Number(actorId) === Number(targetId)) return false;
  return targetRole !== "admin" || nextRole === "admin";
}

export function canPermanentlyDeleteManagedUser({ actorId, targetId, targetRole }) {
  return Number(actorId) !== Number(targetId) && targetRole !== "admin";
}
