import { clampIndicatorPixels } from './position';

type DragState = {
  pointerId: number;
  startX: number;
  startY: number;
  startLeft: number;
  startTop: number;
  moved: boolean;
};

const DRAG_THRESHOLD_PX = 6;

export function createUiDragController(input: {
  shell: HTMLDivElement;
  mount: HTMLButtonElement;
  getMountSize: () => { width: number; height: number };
  getViewportSize: () => { width: number; height: number };
  onDragStart: () => void;
  onDragMove: (left: number, top: number) => void;
  onDragCommit: () => void;
}) {
  const { shell, mount } = input;
  let dragState: DragState | null = null;
  let suppressClickUntil = 0;

  const finishDrag = (pointerId: number) => {
    if (!dragState || dragState.pointerId !== pointerId) {
      return;
    }

    if (dragState.moved) {
      shell.dataset.dragging = 'false';
      suppressClickUntil = Date.now() + 250;
      input.onDragCommit();
    }

    if (mount.hasPointerCapture?.(pointerId)) {
      mount.releasePointerCapture(pointerId);
    }

    dragState = null;
    shell.dataset.dragging = 'false';
  };

  const handlePointerDown = (event: PointerEvent) => {
    if (event.button !== 0 || mount.dataset.visible === 'false') {
      return;
    }

    const rect = mount.getBoundingClientRect();
    dragState = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      startLeft: rect.left,
      startTop: rect.top,
      moved: false,
    };
    mount.setPointerCapture?.(event.pointerId);
  };

  const handlePointerMove = (event: PointerEvent) => {
    if (!dragState || dragState.pointerId !== event.pointerId) {
      return;
    }

    const deltaX = event.clientX - dragState.startX;
    const deltaY = event.clientY - dragState.startY;

    if (!dragState.moved && Math.hypot(deltaX, deltaY) < DRAG_THRESHOLD_PX) {
      return;
    }

    if (!dragState.moved) {
      dragState.moved = true;
      input.onDragStart();
      shell.dataset.dragging = 'true';
    }

    const clamped = clampIndicatorPixels(
      {
        left: dragState.startLeft + deltaX,
        top: dragState.startTop + deltaY,
      },
      input.getMountSize(),
      input.getViewportSize(),
    );

    input.onDragMove(clamped.left, clamped.top);
  };

  const handlePointerUp = (event: PointerEvent) => {
    finishDrag(event.pointerId);
  };

  mount.addEventListener('pointerdown', handlePointerDown);
  mount.addEventListener('pointermove', handlePointerMove);
  mount.addEventListener('pointerup', handlePointerUp);
  mount.addEventListener('pointercancel', handlePointerUp);

  return {
    isActive: () => Boolean(dragState),
    isMoving: () => Boolean(dragState?.moved),
    isClickSuppressed: () => Date.now() < suppressClickUntil,
    destroy() {
      if (dragState) {
        if (mount.hasPointerCapture?.(dragState.pointerId)) {
          mount.releasePointerCapture(dragState.pointerId);
        }
        dragState = null;
        shell.dataset.dragging = 'false';
      }

      mount.removeEventListener('pointerdown', handlePointerDown);
      mount.removeEventListener('pointermove', handlePointerMove);
      mount.removeEventListener('pointerup', handlePointerUp);
      mount.removeEventListener('pointercancel', handlePointerUp);
    },
  };
}
