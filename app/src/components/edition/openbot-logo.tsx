import type { Icon, IconProps } from "@tabler/icons-react";
import { forwardRef } from "react";

/**
 * Le logo d'Escouade (celui d'`EscouadeLogo` et du site), là où va une icône de navigation, à la place
 * de l'orbe d'OpenBot. Un SVG, pour que chaque cadre le dimensionne comme ses icônes Tabler ; `stroke`
 * est accepté et ignoré, faute de trait à dessiner.
 */
export const OpenBotLogo = forwardRef<SVGSVGElement, IconProps>(
  ({ size = 24, stroke: _stroke, ...props }, ref) => (
    <svg
      aria-hidden="true"
      height={size}
      ref={ref}
      viewBox="0 0 32 32"
      width={size}
      xmlns="http://www.w3.org/2000/svg"
      {...props}
    >
      <rect width="32" height="32" rx="8" fill="#0e2c3f" />
      <circle cx="8.6" cy="16" r="4.4" fill="#00e99d" />
      <circle cx="17" cy="16" r="3.4" fill="#8f80ff" />
      <circle cx="24.2" cy="16" r="3.4" fill="#8f80ff" />
    </svg>
  ),
) as unknown as Icon;
OpenBotLogo.displayName = "OpenBotLogo";
