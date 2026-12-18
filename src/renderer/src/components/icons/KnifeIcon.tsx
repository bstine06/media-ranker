import { Icon, type IconProps } from "./Icon";

/** A knife, blade up and to the right (Cull: deciding what goes). */
export function KnifeIcon(props: IconProps) {
    return (
        <Icon viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinejoin="round" strokeLinecap="round" {...props}>
            {/* The blade: a straight back, a curved edge to the point. */}
            <path d="M20.5 3.5 9.2 14.8l2.6 2.6c5.2-3.4 8.2-8 8.7-13.9Z" />
            {/* The handle. */}
            <path d="m9.2 14.8-1.4 1.4m-1 1-2.9 2.9a1.3 1.3 0 0 0 1.8 1.8l2.9-2.9m1-1 1.4-1.4" />
            <path d="m6.8 17.2 2.6 2.6" />
        </Icon>
    );
}
