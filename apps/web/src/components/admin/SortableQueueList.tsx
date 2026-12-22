import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import {
  DndContext,
  DragOverlay,
  closestCenter,
  type Announcements,
  type DndContextProps,
  type DragEndEvent,
} from '@dnd-kit/core';
import {
  SortableContext,
  arrayMove,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { cn } from '../../lib/ui';

const EASING = 'cubic-bezier(0.2, 0.8, 0.2, 1)';
const SLIDE_MS = 220;
const INSTRUCTIONS = {
  draggable:
    'Zum Aufnehmen die Leertaste oder Eingabetaste drücken. Mit den Pfeiltasten verschieben, ' +
    'mit der Leertaste oder Eingabetaste ablegen, mit Escape abbrechen.',
};

/** Props for the element that starts a drag; empty inside the lifted copy. */
export type DragHandleProps = Record<string, unknown> & { ref?: (node: HTMLElement | null) => void };

interface SortableQueueListProps {
  ids: string[];
  sensors: DndContextProps['sensors'];
  isDisabled?: (id: string) => boolean;
  onReorder: (orderedIds: string[]) => void;
  /** Reports a drag in flight, so the owner can hold back reloads. */
  onDraggingChange?: (dragging: boolean) => void;
  renderItem: (id: string, index: number, handle: DragHandleProps, lifted: boolean) => ReactNode;
  className?: string;
  itemClassName: string;
  label?: string;
  /** Human-readable name of an item for screen-reader announcements. */
  getLabel: (id: string) => string;
}

function SortableItem({
  id,
  disabled,
  className,
  children,
}: {
  id: string;
  disabled: boolean;
  className: string;
  children: (handle: DragHandleProps) => ReactNode;
}) {
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging,
    isSorting,
  } = useSortable({ id, disabled, transition: { duration: SLIDE_MS, easing: EASING } });
  return (
    <li
      ref={setNodeRef}
      className={cn(className, isDragging && 'border-dashed border-white/25 opacity-30')}
      style={{
        transform: CSS.Transform.toString(transform),
        // Only while sorting: a transition after the drop would replay the move.
        transition: transition ?? (isSorting ? `transform ${SLIDE_MS}ms ${EASING}` : undefined),
      }}
    >
      {children({ ...attributes, ...listeners, ref: setActivatorNodeRef })}
    </li>
  );
}

/** Vertical drag-and-drop list with a lifted copy under the pointer. */
export function SortableQueueList({
  ids,
  sensors,
  isDisabled,
  onReorder,
  onDraggingChange,
  renderItem,
  className,
  itemClassName,
  label,
  getLabel,
}: SortableQueueListProps) {
  const [activeId, setActiveId] = useState<string | null>(null);
  const draggingRef = useRef(false);
  const notifyRef = useRef(onDraggingChange);
  notifyRef.current = onDraggingChange;

  const setDragging = (id: string | null) => {
    setActiveId(id);
    draggingRef.current = id !== null;
  };

  useEffect(
    () => () => {
      if (draggingRef.current) notifyRef.current?.(false);
    },
    [],
  );

  const cancel = () => {
    setDragging(null);
    onDraggingChange?.(false);
  };

  const position = (id: string | number) => `Position ${ids.indexOf(String(id)) + 1} von ${ids.length}`;
  const name = (id: string | number) => getLabel(String(id));
  const announcements: Announcements = {
    onDragStart: ({ active }) => `${name(active.id)} aufgenommen, ${position(active.id)}.`,
    onDragOver: ({ active, over }) =>
      over ? `${name(active.id)} ist jetzt auf ${position(over.id)}.` : `${name(active.id)} ist außerhalb der Liste.`,
    onDragEnd: ({ active, over }) =>
      over ? `${name(active.id)} auf ${position(over.id)} abgelegt.` : `${name(active.id)} abgelegt.`,
    onDragCancel: ({ active }) => `Verschieben von ${name(active.id)} abgebrochen.`,
  };

  const handleEnd = ({ active, over }: DragEndEvent) => {
    const from = ids.indexOf(String(active.id));
    const to = over ? ids.indexOf(String(over.id)) : -1;
    if (from < 0 || to < 0 || from === to) return cancel();
    setDragging(null);
    // The new order is taken over before the drag flag drops, so no reload slips in between.
    onReorder(arrayMove(ids, from, to));
  };

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      accessibility={{ announcements, screenReaderInstructions: INSTRUCTIONS }}
      onDragStart={({ active }) => {
        setDragging(String(active.id));
        onDraggingChange?.(true);
      }}
      onDragEnd={handleEnd}
      onDragCancel={cancel}
    >
      <SortableContext items={ids} strategy={verticalListSortingStrategy}>
        <ol className={className} aria-label={label}>
          {ids.map((id, index) => (
            <SortableItem key={id} id={id} disabled={isDisabled?.(id) ?? false} className={itemClassName}>
              {(handle) => renderItem(id, index, handle, false)}
            </SortableItem>
          ))}
        </ol>
      </SortableContext>
      {createPortal(
        <DragOverlay dropAnimation={{ duration: 200, easing: EASING }}>
          {activeId && (
            <div
              data-testid="queue-drag-overlay"
              className={cn(itemClassName, 'scale-[1.02] border-white/35 bg-[#141418] shadow-2xl shadow-black/70')}
            >
              {renderItem(activeId, ids.indexOf(activeId), {}, true)}
            </div>
          )}
        </DragOverlay>,
        document.body,
      )}
    </DndContext>
  );
}
