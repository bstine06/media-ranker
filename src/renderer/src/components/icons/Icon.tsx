import type { ReactNode, SVGProps } from "react";

/** What every icon takes. */
export interface IconProps {
    className?: string;
    onClick?: () => void;
}

/** The svg every icon is drawn in: filled with the text colour unless the
 *  icon says otherwise (outline icons pass fill="none" stroke=…). */
export function Icon({
    className,
    onClick,
    children,
    ...svg
}: IconProps & Omit<SVGProps<SVGSVGElement>, "onClick"> & { children: ReactNode }) {
    return (
        <svg xmlns="http://www.w3.org/2000/svg" fill="currentColor" className={className} onClick={onClick} {...svg}>
            {children}
        </svg>
    );
}
