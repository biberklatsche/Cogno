export class BinaryTree<Data> {
  constructor(data: Data | BinaryNode<Data> | undefined = undefined) {
    if (data instanceof BinaryNode) {
      this._root = data as BinaryNode<Data>;
    } else {
      this._root = new BinaryNode<Data>(data);
    }
  }

  private _root: BinaryNode<Data>;

  private static getNode<Data>(
    node: BinaryNode<Data>,
    key: string | undefined,
  ): BinaryNode<Data> | undefined {
    if (!key || !node) {
      return node;
    }
    const nextChar = key.charAt(0);
    if (nextChar === "l") {
      return node.left ? BinaryTree.getNode(node.left, key.substring(1, key.length)) : undefined;
    }
    return node.right ? BinaryTree.getNode(node.right, key.substring(1, key.length)) : undefined;
  }

  get root(): BinaryNode<Data> {
    return this._root;
  }

  add(
    leafKey: string | undefined,
    position: "l" | "r",
    dataParent: Data | undefined = undefined,
    dataChild: Data | undefined = undefined,
  ) {
    return this.insert(leafKey, position, new BinaryNode<Data>(dataChild), dataParent);
  }

  /**
   * Splits the node at `leafKey` - a leaf, or the root to go beside the whole
   * tree - and puts `node`, a leaf or a whole subtree taken out of its own
   * tree, on `position` of the split.
   */
  insert(
    leafKey: string | undefined,
    position: "l" | "r",
    node: BinaryNode<Data>,
    dataParent: Data | undefined = undefined,
  ) {
    const leaf = BinaryTree.getNode(this._root, leafKey);
    if (!leaf) return;
    const newParent = leaf.add(node, position);
    newParent.data = dataParent;
    if (leaf === this._root) {
      this._root = newParent;
    }
    return node.key;
  }

  remove(key: string): BinaryNode<Data> | undefined {
    const node = BinaryTree.getNode(this._root, key);
    if (!node) return;
    const newChild = node.remove();
    if (newChild?.isRoot) {
      this._root = newChild;
    }
    return newChild;
  }

  find(find: (node: BinaryNode<Data>) => boolean): BinaryNode<Data>[] {
    return this._root.find(find);
  }

  /** The branches from the root to the node `key`, and whether it lies in their second half. */
  branchesTo(key: string): { data: Data | undefined; second: boolean }[] {
    return [...key].map((side, depth) => ({
      data: BinaryTree.getNode(this._root, key.slice(0, depth))?.data,
      second: side === "r",
    }));
  }

  first(find: (node: BinaryNode<Data>) => boolean): BinaryNode<Data> | undefined {
    return this._root.first(find);
  }

  getNextLeaf(key: string): BinaryNode<Data> | undefined {
    return this.getNextLeafInternal(key, 1);
  }

  getPreviousLeaf(key: string): BinaryNode<Data> | undefined {
    return this.getNextLeafInternal(key, -1);
  }

  /** Neighbour of `key` in left-to-right leaf order, wrapping at both ends. */
  private getNextLeafInternal(key: string, direction: 1 | -1): BinaryNode<Data> | undefined {
    const leaves = this.find((node) => node.isLeaf);
    const index = leaves.findIndex((leaf) => leaf.key === key);
    if (index === -1) return undefined;
    return leaves[(index + direction + leaves.length) % leaves.length];
  }
}

export class BinaryNode<Data> {
  private _left: BinaryNode<Data> | undefined = undefined;
  private _right: BinaryNode<Data> | undefined = undefined;
  private _parent: BinaryNode<Data> | undefined = undefined;

  constructor(private _data: Data | undefined = undefined) {}

  get isLeaf(): boolean {
    return !this._left && !this._right;
  }

  get isRoot(): boolean {
    return !this._parent;
  }

  get data(): Data | undefined {
    return this._data;
  }

  set data(data: Data | undefined) {
    this._data = data;
  }

  get left(): BinaryNode<Data> | undefined {
    return this._left;
  }

  get right(): BinaryNode<Data> | undefined {
    return this._right;
  }

  get children(): BinaryNode<Data>[] {
    if (this.isLeaf) return [];
    if (!this._left || !this._right) {
      throw new Error("Branch node must have both children.");
    }
    return [this._left, this._right];
  }

  get key(): string {
    return BinaryNode.createKey(this);
  }

  private static createKey<Data>(node: BinaryNode<Data> | undefined): string {
    if (!node || node.isRoot) {
      return "";
    }
    const current = node._parent?._left === node ? "l" : "r";
    return BinaryNode.createKey(node._parent) + current;
  }

  /** Puts a new split in this node's place, holding this node and `node` on `position`. */
  add(node: BinaryNode<Data>, position: "l" | "r"): BinaryNode<Data> {
    const newParent = new BinaryNode<Data>();
    if (this._parent !== undefined) {
      if (this._parent._left === this) {
        this._parent._left = newParent;
      } else {
        this._parent._right = newParent;
      }
    }
    newParent._parent = this._parent;
    this._parent = newParent;
    node._parent = newParent;
    switch (position) {
      case "l":
        newParent._left = node;
        newParent._right = this;
        break;
      case "r":
        newParent._left = this;
        newParent._right = node;
        break;
    }
    return newParent;
  }

  addToNode(node: BinaryNode<Data>, position: "l" | "r"): void {
    node._parent = this;
    switch (position) {
      case "l":
        this._left = node;
        break;
      case "r":
        this._right = node;
        break;
    }
  }

  remove(): BinaryNode<Data> | undefined {
    if (this._parent === undefined) {
      throw new Error("Could not remove root");
    }
    const otherChild = this._parent._left === this ? this._parent._right : this._parent._left;
    if (!otherChild) {
      throw new Error("Parent node has no sibling child.");
    }
    otherChild._parent = this._parent._parent;
    if (this._parent._parent !== undefined) {
      if (this._parent._parent._left === this._parent) {
        this._parent._parent._left = otherChild;
      } else {
        this._parent._parent._right = otherChild;
      }
    }
    this._parent = undefined;
    return otherChild;
  }

  find(find: (node: BinaryNode<Data>) => boolean): BinaryNode<Data>[] {
    const results: BinaryNode<Data>[] = [];
    if (this.isRoot && this.isLeaf && find(this)) {
      return [this];
    }
    if (!this.isLeaf) {
      this.children.forEach((child) => {
        this.findRecursive(child, find, results);
      });
    }
    return results;
  }

  first(find: (node: BinaryNode<Data>) => boolean): BinaryNode<Data> | undefined {
    return this.firstRecursive(this, find);
  }

  private findRecursive(
    currentNode: BinaryNode<Data>,
    find: (node: BinaryNode<Data>) => boolean,
    results: BinaryNode<Data>[],
  ) {
    if (find(currentNode)) {
      results.push(currentNode);
    }
    if (!currentNode.isLeaf) {
      currentNode.children.forEach((c) => {
        this.findRecursive(c, find, results);
      });
    }
  }

  private firstRecursive(
    currentNode: BinaryNode<Data>,
    find: (node: BinaryNode<Data>) => boolean,
  ): BinaryNode<Data> | undefined {
    if (find(currentNode)) {
      return currentNode;
    }
    if (!currentNode.isLeaf) {
      for (const child of currentNode.children) {
        const result = this.firstRecursive(child, find);
        if (!result) {
          continue;
        }
        return result;
      }
    }
    return undefined;
  }
}
