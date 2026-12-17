import { Icon, type IconProps } from "./Icon";

/** An eye; `crossed`: struck through (the Model can't see the tag). */
export function EyeIcon({ crossed = false, ...props }: IconProps & { crossed?: boolean }) {
    return (
        <Icon
            viewBox="0 0 20 20"
            fill="none"
            stroke="currentColor"
            strokeWidth={1.6}
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
            {...props}
        >
            <path d="M1.75 10S4.75 4.25 10 4.25 18.25 10 18.25 10 15.25 15.75 10 15.75 1.75 10 1.75 10z" />
            <circle cx="10" cy="10" r="2.5" />
            {crossed && <path d="M3.5 16.5l13-13" />}
        </Icon>
    );
}
