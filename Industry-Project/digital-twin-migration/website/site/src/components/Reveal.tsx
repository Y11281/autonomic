import { createContext, useContext, useRef, type ReactNode } from 'react';
import { motion, useInView, useReducedMotion } from 'motion/react';
import { cn } from './ui';

/**
 * Fade-rise reveal (12px, 450ms) fired by useInView, once.
 * Inside a <RevealGroup> the group's visibility triggers every child, so a
 * row of cards staggers together; on its own each Reveal watches itself.
 * Everything switches off under prefers-reduced-motion.
 */

const EASE = [0.2, 0.6, 0.2, 1] as const;
const VIEW = { once: true, margin: '0px 0px -8% 0px' } as const;

const GroupContext = createContext<boolean | null>(null);

export function RevealGroup({ children, className }: { children: ReactNode; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const inView = useInView(ref, VIEW);
  return (
    <div ref={ref} className={cn('min-w-0', className)}>
      <GroupContext.Provider value={inView}>{children}</GroupContext.Provider>
    </div>
  );
}

export function useGroupInView(): boolean | null {
  return useContext(GroupContext);
}

type RevealProps = {
  children: ReactNode;
  className?: string;
  delay?: number;
  y?: number;
  duration?: number;
  role?: string;
};

export function Reveal({ children, className, delay = 0, y = 12, duration = 0.45, role }: RevealProps) {
  const ref = useRef<HTMLDivElement>(null);
  const own = useInView(ref, VIEW);
  const group = useGroupInView();
  const inView = group ?? own;
  const reduce = useReducedMotion();

  return (
    <motion.div
      ref={ref}
      className={cn('min-w-0', className)}
      role={role}
      initial={reduce ? false : { opacity: 0, y }}
      animate={inView ? { opacity: 1, y: 0 } : undefined}
      transition={{ duration: reduce ? 0 : duration, delay: reduce ? 0 : delay, ease: EASE }}
    >
      {children}
    </motion.div>
  );
}
