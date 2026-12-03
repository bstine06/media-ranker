import { Icon, type IconProps } from "./Icon";

/** Three lanes side by side (Sweep). */
export function SweepIcon(props: IconProps) {
    return (
        <Icon viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinejoin="round" {...props}>
            <rect x="3" y="4.5" width="5" height="15" rx="1.2" />
            <rect x="9.5" y="4.5" width="5" height="15" rx="1.2" />
            <rect x="16" y="4.5" width="5" height="15" rx="1.2" />
        </Icon>
    );
}
