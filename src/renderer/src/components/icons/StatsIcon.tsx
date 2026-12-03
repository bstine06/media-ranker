import { Icon, type IconProps } from "./Icon";

export function StatsIcon(props: IconProps) {
    return (
        <Icon fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" viewBox="0 0 24 24" {...props}>
            <path d="M4 20h16" />
            <path d="M7 16.5v-5" />
            <path d="M12 16.5V6" />
            <path d="M17 16.5v-8" />
        </Icon>
    );
}
