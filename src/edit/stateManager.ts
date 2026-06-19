import * as vscode from 'vscode';

export interface AnnotationEntry {
  id: string;
  type: 'annotate';
  anchor: { kind: string; selector: string };
  box: { left: number; top: number; width: number; height: number };
  note: string;
  timestamp: number;
}

export interface MoveEntry {
  id: string;
  type: 'move';
  sourceBox: { left: number; top: number; width: number; height: number };
  targetBox: { left: number; top: number; width: number; height: number };
  sourceAnchor: { kind: string; selector: string };
  targetAnchor: { kind: string; selector: string };
  note: string;
  timestamp: number;
}

export type IntentEntry = AnnotationEntry | MoveEntry;

export interface EditEntry {
  selector: string;
  type: string;
  oldValue: unknown;
  newValue: unknown;
  timestamp: number;
}

export class EditStateManager implements vscode.Disposable {
  private edits: EditEntry[] = [];
  private annotations: AnnotationEntry[] = [];
  private moves: MoveEntry[] = [];

  addEdit(edit: EditEntry): void {
    this.edits.push(edit);
  }

  addEdits(edits: EditEntry[]): void {
    this.edits.push(...edits);
  }

  /** Replace all edits (used for live sync — preview sends full list each time). */
  setEdits(edits: EditEntry[]): void {
    this.edits = [...edits];
  }

  getEdits(): EditEntry[] {
    return this.edits;
  }

  getEditCount(): number {
    return this.edits.length;
  }

  clearEdits(): void {
    this.edits = [];
  }

  addAnnotations(anns: AnnotationEntry[]): void {
    this.annotations.push(...anns);
  }

  getAnnotations(): AnnotationEntry[] {
    return this.annotations;
  }

  hasAnnotations(): boolean {
    return this.annotations.length > 0;
  }

  addMoves(mvs: MoveEntry[]): void {
    this.moves.push(...mvs);
  }

  getMoves(): MoveEntry[] {
    return this.moves;
  }

  hasMoves(): boolean {
    return this.moves.length > 0;
  }

  hasAnyContent(): boolean {
    return this.edits.length > 0 || this.annotations.length > 0 || this.moves.length > 0;
  }

  clearAll(): void {
    this.edits = [];
    this.annotations = [];
    this.moves = [];
  }

  toJSON(): string {
    return JSON.stringify(this.edits, null, 2);
  }

  dispose(): void {
    this.edits = [];
  }
}
