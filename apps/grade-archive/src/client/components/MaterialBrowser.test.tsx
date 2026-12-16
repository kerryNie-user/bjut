import { useState } from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { LearningMaterials } from '../learning-status';
import { MaterialBrowser } from './MaterialBrowser';

afterEach(cleanup);

function setup(options: { disabled?: boolean; initialPending?: boolean } = {}) {
  const materials: LearningMaterials = {
    checkedAt: '2026-12-14T06:00:00Z',
    folders: [['课件'], ['空目录']],
    files: [
      { key: '1', name: '第1章.pdf', folders: [], state: 'pending', pendingReason: 'modified' },
      { key: '2', name: '第10章.pdf', folders: [], state: 'marked' },
      { key: '3', name: '第2章.pdf', folders: [], state: 'linked', localName: '自存讲义.pdf' },
      { key: '4', name: '第3章.pdf', folders: [], state: 'downloaded' },
      { key: '5', name: '第1章.pdf', folders: ['课件', '补充材料'], state: 'pending' },
      { key: '6', name: '在线练习', folders: [], state: 'unavailable' },
      { key: '7', name: '第4章.pdf', folders: ['课件'], state: 'downloaded' },
    ],
  };
  const onAction = vi.fn();
  function Browser({ data }: { data: LearningMaterials }) {
    const [pending, setPending] = useState(options.initialPending ?? false);
    return <MaterialBrowser materials={data} pendingOnly={pending} onViewChange={setPending}
      onAction={onAction} disabled={options.disabled ?? false} />;
  }
  const { rerender } = render(<Browser data={materials} />);
  return { materials, onAction, update: (data: LearningMaterials) => rerender(<Browser data={data} />) };
}

const button = (name: string) => screen.getByRole('button', { name });
const click = (name: string) => fireEvent.click(button(name));

it('lists folders first, sorts available files naturally, and puts all pending files last', () => {
  setup();
  const rows = screen.getAllByRole('listitem');
  expect(rows).toHaveLength(7);
  expect(rows.slice(0, 2).every(row => within(row).getByRole('button', { name: /^打开文件夹/ }))).toBe(true);
  expect(button('打开文件夹 课件')).toHaveTextContent('2 个文件 · 待下载 1');
  expect(rows[2]).toHaveTextContent('第2章.pdf');
  expect(rows[3]).toHaveTextContent('第3章.pdf');
  expect(rows[4]).toHaveTextContent('第10章.pdf');
  expect(rows[5]).toHaveTextContent('不可下载');
  expect(within(rows[5]!).queryByRole('button')).toBeNull();
  expect(rows[6]).toHaveClass('is-pending');
  expect(rows[6]).toHaveTextContent('第1章.pdf');
  expect(rows[6]).toHaveTextContent('本机文件有改动');
});

it('expands multiple branches beneath each folder and collapses a branch without hiding its siblings', () => {
  setup();
  const first = button('打开文件夹 课件');
  expect(first).toHaveAttribute('aria-expanded', 'false');
  fireEvent.click(first);
  expect(first).toHaveAttribute('aria-expanded', 'true');
  expect(first.nextElementSibling).toContainElement(button('打开文件夹 补充材料'));
  expect(screen.getByText('第1章.pdf')).toBeVisible();
  click('打开文件夹 补充材料');
  expect(screen.getAllByText('第1章.pdf')).toHaveLength(2);
  expect(button('收起文件夹 补充材料').nextElementSibling).toHaveTextContent('第1章.pdf');
  click('打开文件夹 空目录');
  expect(screen.getByRole('status')).toHaveTextContent('此文件夹为空');
  expect(screen.getByText('第4章.pdf')).toBeVisible();
  click('收起文件夹 课件');
  expect(screen.queryByText('第4章.pdf')).toBeNull();
  expect(screen.getByRole('status')).toHaveTextContent('此文件夹为空');
  fireEvent.click(first);
  expect(button('收起文件夹 补充材料')).toHaveAttribute('aria-expanded', 'true');
});

it('shows all pending items across folders and targets the correct copy for duplicate filenames', () => {
  const { onAction, materials, update } = setup({ initialPending: true });
  expect(button('全课待下载 2')).toHaveAttribute('aria-pressed', 'true');
  expect(screen.getAllByRole('listitem')).toHaveLength(2);
  expect(button('课程根目录')).toBeInTheDocument();
  click('课件 / 补充材料');
  expect(screen.getAllByText('第1章.pdf')).toHaveLength(2);
  const nested = screen.getByRole('list', { name: '补充材料' });
  expect(within(nested).getByRole('listitem')).toHaveFocus();
  fireEvent.click(within(nested).getByRole('button', { name: '下载 第1章.pdf' }));
  expect(onAction).toHaveBeenCalledWith(materials.files[4], 'download');
  click('全课待下载 2');
  update({ ...materials, files: materials.files.filter(file => file.state !== 'pending') });
  expect(screen.getByRole('status')).toHaveTextContent('这门课程没有待下载的文件');
  click('文件夹');
  expect(button('收起文件夹 课件')).toBeInTheDocument();
});

it('dispatches manual mark, existing file, reveal, and undo actions separately', () => {
  const { onAction, materials: { files } } = setup();
  expect(screen.getByText('本机文件 · 自存讲义.pdf')).toBeInTheDocument();
  click('标记为已下载 第1章.pdf');
  click('指定已有文件 第1章.pdf');
  click('撤销标记 第10章.pdf');
  click('取消关联 第2章.pdf');
  click('在文件夹中显示 第2章.pdf');
  click('在文件夹中显示 第3章.pdf');
  expect(onAction.mock.calls).toEqual([
    [files[0], 'mark'], [files[0], 'link'], [files[1], 'reset'],
    [files[2], 'reset'], [files[2], 'reveal'], [files[3], 'reveal'],
  ]);
});

it('allows browsing during a task but disables file actions', () => {
  const { onAction } = setup({ disabled: true });
  expect(button('下载 第1章.pdf')).toBeDisabled();
  click('标记为已下载 第1章.pdf');
  click('取消关联 第2章.pdf');
  click('打开文件夹 课件');
  expect(button('在文件夹中显示 第4章.pdf')).toBeDisabled();
  expect(onAction).not.toHaveBeenCalled();
});
