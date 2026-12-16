import { motion, useReducedMotion } from "motion/react";
import { isNativeShell } from "@/lib/native";
import { cn } from "@/lib/utils";

type BlurFadeProps = {
  children: React.ReactNode;
  className?: string;
  delay?: number;
  duration?: number;
  yOffset?: number;
  once?: boolean;
};

export function BlurFade({
  children,
  className,
  delay = 0,
  duration = 0.45,
  yOffset = 10,
}: BlurFadeProps) {
  const reduce = useReducedMotion();

  if (reduce) return <div className={cn(className)}>{children}</div>;

  const native = isNativeShell();

  return (
    <motion.div
      initial={{ opacity: 0, y: Math.min(yOffset, native ? 6 : 8) }}
      animate={{ opacity: 1, y: 0 }}
      transition={{
        delay: native ? Math.min(delay, 0.12) : Math.min(delay, 0.18),
        duration: native ? Math.min(duration, 0.16) : Math.min(duration, 0.22),
        ease: [0.22, 1, 0.36, 1],
      }}
      className={cn(className)}
    >
      {children}
    </motion.div>
  );
}
