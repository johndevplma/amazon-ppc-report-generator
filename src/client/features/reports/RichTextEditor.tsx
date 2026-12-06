/**
 * Insight text editor: paragraphs, bold and bullet lists only (tiptap). The value is read once on mount
 * (remount with a new `key` to load other content); every change is reported as `RichText`.
 * Shortcuts: Ctrl/Cmd+B bold, "- " or "* " at the start of a line starts a bullet, Ctrl/Cmd+Shift+8 toggles bullets.
 */
import type { RichText } from '@shared/reports';
import { EditorContent, useEditor, useEditorState } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { Bold, List } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { cn } from '@/lib/utils';
import { docToRichText, richTextEqual, richTextToDoc, type DocNode } from './richtext';

const EXTENSIONS = [
  StarterKit.configure({
    heading: false,
    italic: false,
    strike: false,
    underline: false,
    code: false,
    codeBlock: false,
    blockquote: false,
    orderedList: false,
    horizontalRule: false,
    hardBreak: false,
    link: false,
    dropcursor: false,
    gapcursor: false,
    trailingNode: false,
  }),
];

export function RichTextEditor({
  id,
  value,
  onChange,
  disabled = false,
  placeholder,
  labelledBy,
  describedBy,
  minRows = 3,
}: {
  id: string;
  value: RichText;
  onChange: (rt: RichText) => void;
  disabled?: boolean;
  placeholder?: string;
  labelledBy: string;
  describedBy?: string;
  minRows?: number;
}) {
  const last = useRef<RichText>(value);
  const onChangeRef = useRef(onChange);
  useEffect(() => {
    onChangeRef.current = onChange;
  }, [onChange]);

  const editor = useEditor({
    extensions: EXTENSIONS,
    content: richTextToDoc(value),
    editable: !disabled,
    immediatelyRender: true,
    editorProps: {
      attributes: {
        id,
        role: 'textbox',
        'aria-multiline': 'true',
        'aria-labelledby': labelledBy,
        ...(describedBy ? { 'aria-describedby': describedBy } : {}),
        spellcheck: 'true',
        class: 'min-h-[var(--rt-min)] px-3 py-2 outline-none',
      },
    },
    onUpdate: ({ editor: ed }) => {
      const next = docToRichText(ed.getJSON() as DocNode);
      if (richTextEqual(next, last.current)) return;
      last.current = next;
      onChangeRef.current(next);
    },
  });

  useEffect(() => {
    editor.setEditable(!disabled);
  }, [editor, disabled]);

  const state = useEditorState({
    editor,
    selector: ({ editor: ed }) => ({
      bold: ed.isActive('bold'),
      bullet: ed.isActive('bulletList'),
      empty: ed.isEmpty,
    }),
  });

  return (
    <div
      className={cn(
        'group/rt relative rounded-md border border-input bg-card text-sm shadow-xs transition-[border-color,box-shadow] duration-150 ease-(--ease-out)',
        disabled ? 'bg-muted/40' : 'focus-within:border-ring focus-within:ring-1 focus-within:ring-ring',
      )}
      style={{ ['--rt-min' as string]: `${minRows * 1.5 + 1}rem` }}
    >
      {!disabled ? (
        <div className="flex items-center gap-0.5 border-b px-1 py-1" role="toolbar" aria-label="Formatting" aria-controls={id}>
          <ToolButton
            label="Bold"
            shortcut="Ctrl+B"
            active={state.bold}
            onClick={() => editor.chain().focus().toggleBold().run()}
          >
            <Bold />
          </ToolButton>
          <ToolButton
            label="Bulleted list"
            shortcut="Ctrl+Shift+8"
            active={state.bullet}
            onClick={() => editor.chain().focus().toggleBulletList().run()}
          >
            <List />
          </ToolButton>
        </div>
      ) : null}
      <div className="relative">
        {state.empty && placeholder ? (
          <p aria-hidden className="pointer-events-none absolute inset-x-3 top-2 text-muted-foreground select-none">
            {disabled ? 'Empty' : placeholder}
          </p>
        ) : null}
        <EditorContent
          editor={editor}
          className="leading-6 [&_li]:my-0.5 [&_li>p]:my-0 [&_p]:my-1.5 [&_p:first-child]:mt-0 [&_p:last-child]:mb-0 [&_strong]:font-semibold [&_ul]:my-1.5 [&_ul]:list-disc [&_ul]:pl-5 [&_ul:first-child]:mt-0 [&_ul:last-child]:mb-0 [&_li::marker]:text-muted-foreground"
        />
      </div>
    </div>
  );
}

function ToolButton({
  label,
  shortcut,
  active,
  onClick,
  children,
}: {
  label: string;
  shortcut: string;
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={active}
      title={`${label} (${shortcut})`}
      // Keep the caret in the editor.
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
      className={cn(
        'inline-flex size-7 items-center justify-center rounded-sm text-muted-foreground transition-[color,background-color,transform] duration-150 ease-(--ease-out) hover:bg-accent hover:text-accent-foreground active:scale-[0.97] [&_svg]:size-4',
        active && 'bg-accent text-accent-foreground',
      )}
    >
      {children}
    </button>
  );
}
