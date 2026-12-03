import { Icon, type IconProps } from "./Icon";

export function PinIcon(props: IconProps) {
    return (
        <Icon viewBox="0 0 20 20" aria-hidden="true" {...props}>
            <path d="M6.5 2h7v1.5l-1 1V9l3 2.5V13h-4.75v4.5L10 19l-.75-1.5V13H4.5v-1.5l3-2.5V4.5l-1-1z" />
        </Icon>
    );
}
