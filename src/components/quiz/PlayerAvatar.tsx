import { Avatar } from '@/components/ui/Avatar';
import { avatarUrl } from '@/utils/avatar';

/** Profile picture, or initials as a placeholder for people without one. */
export function PlayerAvatar({ uid, name, avatarUpdatedAt, className }: { uid: number; name: string; avatarUpdatedAt?: number; className?: string }) {
  return <Avatar src={avatarUrl(uid, avatarUpdatedAt)} name={name} size="md" className={className} />;
}
