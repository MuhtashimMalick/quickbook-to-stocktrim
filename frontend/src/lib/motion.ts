import { useGSAP } from "@gsap/react";
import gsap from "gsap";
import { useEffect, useRef, type RefObject } from "react";

gsap.registerPlugin(useGSAP);

/** Motion tokens (seconds / px): see DESIGN.md. */
export const MOTION = { enter: 0.2, stagger: 0.04, rise: 6, ease: "power2.out", progress: 0.4, drawerIn: 0.22, drawerOut: 0.15 } as const;

const NO_PREFERENCE = "(prefers-reduced-motion: no-preference)";
const REDUCE = "(prefers-reduced-motion: reduce)";

/**
 * Route enter: the container's children fade in with a small rise, staggered.
 * With prefers-reduced-motion nothing is registered, so everything is already in its final state.
 */
export function useRouteEnter(scope: RefObject<HTMLElement | null>): void {
  useGSAP(
    () => {
      const mm = gsap.matchMedia();
      mm.add(NO_PREFERENCE, () => {
        gsap.from(scope.current?.children ?? [], {
          autoAlpha: 0,
          y: MOTION.rise,
          duration: MOTION.enter,
          stagger: MOTION.stagger,
          ease: MOTION.ease,
          clearProps: "transform,opacity,visibility",
        });
      });
      return () => mm.revert();
    },
    { scope },
  );
}

/** Something changed in place (an order moved on a step): it fades back in. Not on first show, and not with reduced motion. */
export function useChangeMotion(ref: RefObject<HTMLElement | null>, value: string): void {
  const previous = useRef(value);
  useGSAP(
    () => {
      if (previous.current === value) return;
      previous.current = value;
      const mm = gsap.matchMedia();
      mm.add(NO_PREFERENCE, () => {
        gsap.from(ref.current, { autoAlpha: 0, y: MOTION.rise, duration: MOTION.enter, ease: MOTION.ease, clearProps: "transform,opacity,visibility" });
      });
      return () => mm.revert();
    },
    { dependencies: [value], revertOnUpdate: true },
  );
}

/** Progress bar fill: tweens scaleX to the new ratio; with reduced motion it jumps straight to the final state. */
export function useProgressTween(ref: RefObject<HTMLElement | null>, ratio: number): void {
  const previous = useRef(0);
  useGSAP(
    () => {
      const el = ref.current;
      if (!el) return;
      const from = previous.current;
      previous.current = ratio;
      const mm = gsap.matchMedia();
      mm.add(NO_PREFERENCE, () => {
        gsap.fromTo(el, { scaleX: from }, { scaleX: ratio, duration: MOTION.progress, ease: MOTION.ease });
      });
      mm.add(REDUCE, () => {
        gsap.set(el, { scaleX: ratio });
      });
      return () => mm.revert();
    },
    { dependencies: [ratio], revertOnUpdate: true },
  );
}

/**
 * Side drawer: slides in from the right (0.22 s) and out (0.15 s, then `onClosed`). With reduced motion it appears at once and
 * `onClosed` fires immediately when `closing` turns true.
 */
export function useDrawerMotion(panel: RefObject<HTMLElement | null>, overlay: RefObject<HTMLElement | null>, closing: boolean, onClosed: () => void): void {
  const done = useRef(onClosed);
  useEffect(() => {
    done.current = onClosed;
  });
  useGSAP(() => {
    const mm = gsap.matchMedia();
    mm.add(NO_PREFERENCE, () => {
      gsap.from(panel.current, { xPercent: 100, duration: MOTION.drawerIn, ease: MOTION.ease, clearProps: "transform" });
      gsap.from(overlay.current, { autoAlpha: 0, duration: MOTION.drawerIn, clearProps: "opacity,visibility" });
    });
    return () => mm.revert();
  }, []);
  useGSAP(
    () => {
      if (!closing) return;
      const mm = gsap.matchMedia();
      mm.add(NO_PREFERENCE, () => {
        gsap.to(panel.current, { xPercent: 100, duration: MOTION.drawerOut, ease: "power2.in", onComplete: () => done.current() });
        gsap.to(overlay.current, { autoAlpha: 0, duration: MOTION.drawerOut });
      });
      mm.add(REDUCE, () => done.current());
      return () => mm.revert();
    },
    { dependencies: [closing] },
  );
}
