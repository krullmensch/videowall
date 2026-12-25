import { Instagram, MailIn, PlaylistPlay, Settings, Tv } from 'iconoir-react';
import { cn } from '../../../lib/ui';

export type AdminMobileTab = 'live' | 'eingang' | 'queue' | 'stories' | 'mehr';

export interface AdminMobileTabBarProps {
  activeTab: AdminMobileTab;
  onSelectTab: (tab: AdminMobileTab) => void;
  eingangCount: number;
  queueCount: number;
  storiesPendingCount?: number;
}

const TABS: Array<{ id: AdminMobileTab; label: string; Icon: typeof Tv }> = [
  { id: 'live', label: 'Live', Icon: Tv },
  { id: 'eingang', label: 'Eingang', Icon: MailIn },
  { id: 'queue', label: 'Beiträge', Icon: PlaylistPlay },
  { id: 'stories', label: 'Stories', Icon: Instagram },
  { id: 'mehr', label: 'Mehr', Icon: Settings },
];

/**
 * Fixed bottom tab bar for the mobile admin. Sits in the flow of the page (parent is the
 * flex column), so `shrink-0` + safe-area padding is enough — no `position: fixed` overlap math.
 */
export function AdminMobileTabBar({
  activeTab,
  onSelectTab,
  eingangCount,
  queueCount,
  storiesPendingCount,
}: AdminMobileTabBarProps) {
  return (
    <nav
      aria-label="Admin-Bereiche"
      className="shrink-0 flex items-stretch border-t border-white/10 bg-black px-1 pt-1 pb-[max(0.4rem,env(safe-area-inset-bottom))]"
    >
      {TABS.map(({ id, label, Icon }) => {
        const isActive = activeTab === id;
        const badge =
          id === 'eingang'
            ? eingangCount
            : id === 'queue'
              ? queueCount
              : id === 'stories'
                ? (storiesPendingCount ?? 0)
                : 0;
        return (
          <button
            key={id}
            type="button"
            aria-current={isActive ? 'page' : undefined}
            onClick={() => onSelectTab(id)}
            className={cn(
              'relative flex min-h-[52px] flex-1 touch-manipulation flex-col items-center justify-center gap-0.5 rounded-xl text-[12px] font-medium transition-colors',
              isActive ? 'text-white' : 'text-zinc-400 active:bg-white/[0.06] active:text-zinc-300',
            )}
          >
            <span className="relative">
              <Icon className="size-5" aria-hidden="true" />
              {badge > 0 && (
                <span
                  aria-hidden="true"
                  className={cn(
                    'absolute -right-2.5 -top-1.5 flex h-[18px] min-w-[18px] items-center justify-center rounded-full px-1 font-mono text-[12px] leading-none font-semibold tabular-nums',
                    id === 'eingang' ? 'bg-white text-black' : 'bg-white/15 text-zinc-200',
                  )}
                >
                  {badge > 99 ? '99+' : badge}
                </span>
              )}
            </span>
            <span>{label}</span>
          </button>
        );
      })}
    </nav>
  );
}
