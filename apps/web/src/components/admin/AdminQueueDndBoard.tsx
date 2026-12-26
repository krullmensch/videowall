import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import {
  DndContext,
  DragOverlay,
  closestCenter,
  closestCorners,
  pointerWithin,
  useDraggable,
  useDroppable,
  type Announcements,
  type CollisionDetection,
  type DndContextProps,
  type DragEndEvent,
} from '@dnd-kit/core';
import { SortableContext, arrayMove, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { cn } from '../../lib/ui';
import { EASING, INSTRUCTIONS, SortableItem, type DragHandleProps } from './SortableQueueList';

export const AKTIV_DROP_ID = 'aktiv-dropzone';
export const INAKTIV_DROP_ID = 'inaktiv-dropzone';

type Source = 'aktiv' | 'inaktiv';

export type QueueDrop =
  | { type: 'noop' }
  | { type: 'reorder'; orderedIds: string[] }
  | { type: 'deactivate'; id: string }
  | { type: 'activate'; id: string; orderedIds: string[] };

/** What dropping `activeId` onto `overId` (a row or one of the two groups) means. */
export function resolveQueueDrop({
  activeId,
  overId,
  activeIds,
  inactiveIds,
  canActivate,
}: {
  activeId: string;
  overId: string | null;
  activeIds: string[];
  inactiveIds: string[];
  canActivate: (id: string) => boolean;
}): QueueDrop {
  const noop: QueueDrop = { type: 'noop' };
  if (overId === null) return noop;
  const from = activeIds.indexOf(activeId);
  const to = activeIds.indexOf(overId);
  if (from >= 0) {
    if (overId === INAKTIV_DROP_ID || inactiveIds.includes(overId)) return { type: 'deactivate', id: activeId };
    if (to < 0 || to === from) return noop;
    return { type: 'reorder', orderedIds: arrayMove(activeIds, from, to) };
  }
  if (!inactiveIds.includes(activeId) || !canActivate(activeId)) return noop;
  if (to < 0 && overId !== AKTIV_DROP_ID) return noop;
  const orderedIds = [...activeIds];
  orderedIds.splice(to < 0 ? orderedIds.length : to, 0, activeId);
  return { type: 'activate', id: activeId, orderedIds };
}

/**
 * Pointer: only what is under it counts, so a drop outside both groups does nothing; a row wins over its
 * group. Keyboard (no pointer): the closest target (the groups are switched off then, so it only sorts),
 * but none for a row from „Inaktiv“ — it has no droppable of its own, so the arrow keys could not move it
 * and the closest target would be an arbitrary one.
 */
export function queueCollision(source: Source | null, activeIds: string[]): CollisionDetection {
  return (args) => {
    const pointer = args.pointerCoordinates;
    if (!pointer) {
      return source === 'inaktiv' ? [] : closestCorners(args);
    }
    const within = pointerWithin(args);
    const row = within.find((c) => activeIds.includes(String(c.id)));
    if (row) return [row];
    if (!within.some((c) => c.id === AKTIV_DROP_ID)) return within;
    // Inside „Aktiv“ but between the rows.
    if (source === 'aktiv') {
      const rows = args.droppableContainers.filter((c) => activeIds.includes(String(c.id)));
      return closestCenter({ ...args, droppableContainers: rows });
    }
    const firstTop = args.droppableRects.get(activeIds[0] ?? '')?.top;
    const next = activeIds.find((id) => (args.droppableRects.get(id)?.bottom ?? -Infinity) > pointer.y);
    // Before the next row; above the first or below the last one it goes to the end.
    return next && firstTop !== undefined && pointer.y >= firstTop ? [{ id: next }] : within;
  };
}

interface AdminQueueDndBoardProps {
  activeIds: string[];
  inactiveIds: string[];
  /** Only finished renders may enter „Aktiv“. */
  canActivate: (id: string) => boolean;
  isDisabled?: (id: string) => boolean;
  sensors: DndContextProps['sensors'];
  onReorderActive: (ids: string[]) => void;
  onDeactivate: (id: string) => void;
  /** `orderedIds` is the whole new „Aktiv“ order including `id`. */
  onActivateAt: (id: string, orderedIds: string[]) => void;
  /**
   * Reports a drag in flight. After a reorder or an activation it is not called with `false`: the saving
   * action releases the reload lock itself, so no reload slips in before it.
   */
  onDraggingChange?: (dragging: boolean) => void;
  /** Heading with id `grp-aktiv`. */
  activeHeading: ReactNode;
  /** Heading with id `grp-inaktiv`. */
  inactiveHeading: ReactNode;
  activeEmpty: ReactNode;
  itemClassName: string;
  /** Added to the rows under „Inaktiv“. */
  inactiveItemClassName?: string;
  renderActiveItem: (id: string, index: number, handle: DragHandleProps, lifted: boolean) => ReactNode;
  /** `handle` is null for a Beitrag that may not be activated. */
  renderInactiveItem: (id: string, handle: DragHandleProps | null, lifted: boolean) => ReactNode;
  getLabel: (id: string) => string;
}

function InactiveItem({
  id,
  draggable,
  disabled,
  className,
  children,
}: {
  id: string;
  draggable: boolean;
  disabled: boolean;
  className: string;
  children: (handle: DragHandleProps | null) => ReactNode;
}) {
  const { listeners, setNodeRef, setActivatorNodeRef, isDragging } = useDraggable({
    id,
    disabled: !draggable || disabled,
  });
  return (
    <li ref={setNodeRef} className={cn(className, isDragging && 'border-dashed border-white/25 opacity-30')}>
      {/* Pointer only; with the keyboard a Beitrag is activated through „Aktivieren“. */}
      {children(
        draggable
          ? { ...listeners, onKeyDown: undefined, tabIndex: -1, 'aria-hidden': true, ref: setActivatorNodeRef }
          : null,
      )}
    </li>
  );
}

function DropGroup({
  id,
  disabled,
  highlight,
  labelledBy,
  className,
  children,
}: {
  id: string;
  disabled: boolean;
  highlight: boolean;
  labelledBy: string;
  className: string;
  children: ReactNode;
}) {
  const { setNodeRef } = useDroppable({ id, disabled });
  return (
    <div
      ref={setNodeRef}
      role="group"
      aria-labelledby={labelledBy}
      className={cn(className, highlight && 'border-white/60 bg-white/[0.06]')}
    >
      {children}
    </div>
  );
}

/** „Aktiv“ (sortable) and „Inaktiv“ in one drag context, so Beiträge can be dragged between them. */
export function AdminQueueDndBoard({
  activeIds,
  inactiveIds,
  canActivate,
  isDisabled,
  sensors,
  onReorderActive,
  onDeactivate,
  onActivateAt,
  onDraggingChange,
  activeHeading,
  inactiveHeading,
  activeEmpty,
  itemClassName,
  inactiveItemClassName,
  renderActiveItem,
  renderInactiveItem,
  getLabel,
}: AdminQueueDndBoardProps) {
  /** `keyboard` drags only sort; „Deaktivieren“ and „Aktivieren“ are the keyboard routes across. */
  const [drag, setDrag] = useState<{ id: string; source: Source; keyboard: boolean } | null>(null);
  const [overId, setOverId] = useState<string | null>(null);
  const draggingRef = useRef(false);
  const notifyRef = useRef(onDraggingChange);
  notifyRef.current = onDraggingChange;

  useEffect(
    () => () => {
      if (draggingRef.current) notifyRef.current?.(false);
    },
    [],
  );

  const reset = () => {
    draggingRef.current = false;
    setDrag(null);
    setOverId(null);
  };

  const cancel = () => {
    reset();
    onDraggingChange?.(false);
  };

  const handleEnd = ({ active, over }: DragEndEvent) => {
    const drop = resolveQueueDrop({
      activeId: String(active.id),
      overId: over ? String(over.id) : null,
      activeIds,
      inactiveIds,
      canActivate,
    });
    if (drop.type === 'noop') return cancel();
    if (drop.type === 'deactivate') {
      cancel();
      return onDeactivate(drop.id);
    }
    reset();
    if (drop.type === 'reorder') onReorderActive(drop.orderedIds);
    else onActivateAt(drop.id, drop.orderedIds);
  };

  const name = (id: string | number) => getLabel(String(id));
  const where = (id: string | number) => {
    const index = activeIds.indexOf(String(id));
    if (index >= 0) return `Position ${index + 1} von ${activeIds.length}`;
    return id === AKTIV_DROP_ID ? 'Aktiv' : 'Inaktiv';
  };
  const announcements: Announcements = {
    onDragStart: ({ active }) => `${name(active.id)} aufgenommen, ${where(active.id)}.`,
    onDragOver: ({ active, over }) =>
      over ? `${name(active.id)} ist jetzt auf ${where(over.id)}.` : `${name(active.id)} ist außerhalb der Liste.`,
    onDragEnd: ({ active, over }) =>
      over ? `${name(active.id)} auf ${where(over.id)} abgelegt.` : `${name(active.id)} abgelegt.`,
    onDragCancel: ({ active }) => `Verschieben von ${name(active.id)} abgebrochen.`,
  };

  const overInactive =
    drag?.source === 'aktiv' && overId !== null && (overId === INAKTIV_DROP_ID || inactiveIds.includes(overId));
  const overActive =
    drag?.source === 'inaktiv' && overId !== null && (overId === AKTIV_DROP_ID || activeIds.includes(overId));

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={queueCollision(drag?.source ?? null, activeIds)}
      accessibility={{ announcements, screenReaderInstructions: INSTRUCTIONS }}
      onDragStart={({ active, activatorEvent }) => {
        const id = String(active.id);
        draggingRef.current = true;
        setDrag({
          id,
          source: activeIds.includes(id) ? 'aktiv' : 'inaktiv',
          keyboard: activatorEvent instanceof KeyboardEvent,
        });
        onDraggingChange?.(true);
      }}
      onDragOver={({ over }) => setOverId(over ? String(over.id) : null)}
      onDragEnd={handleEnd}
      onDragCancel={cancel}
    >
      <DropGroup
        id={AKTIV_DROP_ID}
        disabled={drag?.keyboard ?? false}
        highlight={overActive}
        labelledBy="grp-aktiv"
        className="flex flex-col gap-3 rounded-xl border border-emerald-400/30 bg-emerald-400/[0.06] p-3"
      >
        {activeHeading}
        <SortableContext items={activeIds} strategy={verticalListSortingStrategy}>
          {activeIds.length === 0 ? (
            activeEmpty
          ) : (
            <ol className="flex flex-col gap-2" aria-label="Aktive Beiträge in Wiedergabe-Reihenfolge">
              {activeIds.map((id, index) => (
                <SortableItem
                  key={id}
                  id={id}
                  disabled={isDisabled?.(id) ?? false}
                  // A row from „Inaktiv“ is inserted before the one it is over.
                  className={cn(itemClassName, drag?.source === 'inaktiv' && overId === id && 'border-t-emerald-300')}
                >
                  {(handle) => renderActiveItem(id, index, handle, false)}
                </SortableItem>
              ))}
            </ol>
          )}
        </SortableContext>
      </DropGroup>

      {(inactiveIds.length > 0 || (drag?.source === 'aktiv' && !drag.keyboard)) && (
        <DropGroup
          id={INAKTIV_DROP_ID}
          disabled={drag?.keyboard ?? false}
          highlight={overInactive}
          labelledBy="grp-inaktiv"
          className="mt-2 flex flex-col gap-3 rounded-xl border border-dashed border-white/15 p-3"
        >
          {inactiveHeading}
          {inactiveIds.length === 0 ? (
            <p className="rounded-lg border border-dashed border-white/25 p-4 text-center text-[13px] text-zinc-400">
              Hier ablegen zum Deaktivieren
            </p>
          ) : (
            <ul className="flex flex-col gap-2" aria-label="Inaktive Beiträge">
              {inactiveIds.map((id) => (
                <InactiveItem
                  key={id}
                  id={id}
                  draggable={canActivate(id)}
                  disabled={isDisabled?.(id) ?? false}
                  className={cn(itemClassName, inactiveItemClassName)}
                >
                  {(handle) => renderInactiveItem(id, handle, false)}
                </InactiveItem>
              ))}
            </ul>
          )}
        </DropGroup>
      )}

      {createPortal(
        <DragOverlay dropAnimation={{ duration: 200, easing: EASING }}>
          {drag && (
            <div
              data-testid="queue-drag-overlay"
              className={cn(itemClassName, 'scale-[1.02] border-white/35 bg-[#141418] shadow-2xl shadow-black/70')}
            >
              {drag.source === 'aktiv'
                ? renderActiveItem(drag.id, activeIds.indexOf(drag.id), {}, true)
                : renderInactiveItem(drag.id, {}, true)}
            </div>
          )}
        </DragOverlay>,
        document.body,
      )}
    </DndContext>
  );
}
