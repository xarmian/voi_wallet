export function proposalStatusTone(status: string) {
  switch (status) {
    case 'posting':
    case 'sending':
    case 'checking':
      return 'busy';
    case 'scheduled':
    case 'sent':
    case 'changed':
      return 'success';
    case 'declined':
    case 'notSent':
    case 'failed':
      return 'error';
    case 'expired':
    case 'withdrawn':
    case 'membersChanged':
      return 'muted';
    default:
      return 'waiting';
  }
}
