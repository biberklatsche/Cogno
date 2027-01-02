import { Component, Inject, signal } from "@angular/core";
import { WorkspacesPort } from "@cogno/core/api/workspaces-port";
import { ColorName } from "@cogno/shared/support";
import { ColorSelectComponent, DIALOG_DATA, DialogRef } from "@cogno/shared/ui";
import { AutofocusDirective } from "./autofocus.directive";

/** The workspace the dialog edits; without an id it creates one. */
export interface WorkspaceDialogData {
  readonly id?: string;
  readonly name: string;
  readonly color?: string;
}

@Component({
  selector: "app-workspace-edit-dialog",
  standalone: true,
  imports: [AutofocusDirective, ColorSelectComponent],
  styles: [
    `
          .container {
              display: flex;
              flex-direction: column;
              gap: 1rem;
          }  
          .actions {
            display: flex;
            justify-content: flex-end;
            gap: 8px;
            margin-top: 12px;
          }
          .workspace-input {
            width: 100%;
            box-sizing: border-box;
          }
        `,
  ],
  template: `
          <div class="container">
            <input class="workspace-input"
                   type="text"
                   placeholder="Enter a workspace name"
                   [value]="name()"
                   (input)="onNameInput($event)"
                   (keydown.enter)="onSave()"
                   (keydown.escape)="onCancel()"
                   [appAutofocus]="true"/>
             <app-color-select [selectedColorName]="color()" [showDefault]="false" (colorSelected)="selectColor($event)"></app-color-select>
            <div class="actions">
              <button type="button" class="button" (click)="onCancel()">Cancel</button>
              <button type="button" class="button primary" (click)="onSave()">Save</button>
            </div>
          </div>
        `,
})
export class WorkspaceEditDialogComponent {
  constructor(
    private readonly workspaces: WorkspacesPort,
    private readonly dialogRef: DialogRef<void>,
    @Inject(DIALOG_DATA) readonly workspace: WorkspaceDialogData,
  ) {}

  readonly name = signal<string>(this.workspace.name);
  readonly color = signal<ColorName | undefined>(this.workspace.color as ColorName | undefined);

  onNameInput(event: Event): void {
    const value = (event.target as HTMLInputElement).value ?? "";
    this.name.set(value);
  }

  onSave(): void {
    const name = this.name().trim();
    if (name.length > 0) {
      const details = { name, color: this.color() };
      void (this.workspace.id
        ? this.workspaces.edit(this.workspace.id, details)
        : this.workspaces.create(details));
    }
    this.dialogRef.close();
  }

  onCancel(): void {
    this.dialogRef.close();
  }

  selectColor(color: ColorName): void {
    this.color.set(color);
  }
}
