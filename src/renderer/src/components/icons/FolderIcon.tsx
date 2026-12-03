import { Icon, type IconProps } from "./Icon";

export function FolderIcon(props: IconProps) {
    return (
        <Icon viewBox="0 0 20 20" {...props}>
            <path d="M2 4a2 2 0 012-2h3l2 2h7a2 2 0 012 2v1H2V4z" />
            <path d="M2 7h16v7a2 2 0 01-2 2H4a2 2 0 01-2-2V7z" />
        </Icon>
    );
}
