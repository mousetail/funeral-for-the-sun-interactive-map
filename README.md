# Funeral for the Sun Interactive Map

A interactive map for the game [Funeral for the Sun](https://store.steampowered.com/app/4088360).

This project is built using `vite`.

All the details and relationships are stored in [family.yaml](./family.yaml). The file defines each character, their portraints, their alternate names, and their order determines how they are positioned on the grid.

### Trees

A tree is an entirely independent group of people. They are a way to keep this from devolving into a unreadable tangled mess of connections. Connections are only drawn between people in the same tree, and people can appear in multiple trees if appropriate. (eg. Oscar appears in both the Acosta and the Solanor tree)

Depending on the act number, some trees may be strict subsets of each other. For this reason, we have a `priority` system. The highest priority is 1, and it counts up. When tree only contains people already in a higher priority tree, we just hide the tree. This avoids, for example, showing a Rutherford tree in Act 2 which would just have Nate and Martha again who are already both in the Solanor tree.

A tree's `label` can change over time using the same `act`/`until` keys as a person's names, e.g. the Solanors only become the False Solanors in act 8. Unlike people, there can be only one name active at a time.

```yaml
label:
  - {name: "The Solanors", until: 7}
  - {name: "The False Solanors", act: 8}
```

### People

A person has an id (user to reference them in connections), one or more names, what trees they appear in, and a generation number (which determined which column they appear in). In this document we order them by generation. Within a generation, we the order determined how they appear ordered in each tree, so we pick an order for visual appeal (eg. couples should appear together or the lines between them will intersect other people).

The ID of a person is typically `first-last`. In some cases, I had to add some extra things to disambiguate (franco solanor, jose acosta, etc.).

There are also bridges. They appear in the list of people but just exist to route connections through. For example, for Aural Vascencelos whose parents are many generations before her. In this case, we use junctions/bridges to be able to finely control and reserve space for this line to go. You can recognize them because they have no name and no photos.

The `facts` field is used for random trivia and speculation about a character. Ideally based on actual evidence from the game. (see [Person sidebar](#person-sidebar)).

```yaml
- id: oscar-solanor
  names: ["Oscar Solanor"]
  facts:
    - "Actively protested against the regime, including being arrested several times."
```

### Acts

I thought it would be fun to see the family tree evolve over time, so I divided the tree in acts `acts:`. I typically divide an act whenever you complete the checklist and need to talk to Cedro. The acts are named roughly after the area you unlock in this act.

```yaml
acts:
  1: "Act One"
  2: "Act Two"
```

Acts are also intended to be spoiler gates. If you are stuck on act 2 you can look at the map and find the full family tree at that stage without spoiling any later content.

Acts effect the following things:

1. **Portraits**: the act they are first seen in:

```yaml
photos:
  - name: xenacko(younger)
    act: 1
```

2. **People**: The act they first appear in. If not explicitly specified, uses the act of their first portrait.

3. **Tree memberships**: Sometimes, a person even appearing in a certain family tree is a spoiler for a future relationships. A tree membership has a act number to prevent them from showing in a tree before the the relationship that links them to a tree is confirmed.

```yaml
trees: [{id: solanor, act: 2}, rutherford]
```

4. **Names** — Sometimes, a persons "true" name or an alternate name is only revealed later. Uniquely, you can also use `until`, usually if a name is replaced by a more descriptive name and having both would be redundant.

```yaml
names:
  - {name: Franco Solanor, until: 4}
  - {name: Franco Solanor XVI, act: 5}
```

5. **Relationships** can also be locked until a certain act number.

```yaml
- { type: lovers, from: marta-rutherford, to: lazaro-herrera, act: 4 }
```

### Connections

Last part of the file is connections. These are family (parent, adoption, and ancestor), romantic (marriage and lovers), and killed.

While direction does not matter that much in the tree view, try to keep the ordering consistent (parent to child, not the other way around).

### Person sidebar

Clicking a person opens a sidebar with a simplified diagram of everyone they are connected to, plus their `facts`. Unlike the tree, the sidebar shows a person's connections across *every* tree, and it ignores the act slider for connections (it is a character reference, so it may spoil later acts).

Killed relationships are shown only in the side bar

```yaml
- { type: killed, from: someone, to: someone-else }
```

### Suggesting facts

We have a small form at the end of the side bar where people can suggest facts about characters. This uses FormSpree with Discord integration in the backend.

# Images

The images have been extracted from the game pack.

# Contributing

I welcome contributions. Including, but not limited, to the following:

- Spelling Corrections (I definitely made mistaked, especailly with accents and diacrytics)
- Fixing connections and adding info
- Adding more metadata. Like I'd really like to know when you first meet a character so you can create a time line of how much of the tree is availible at which point in the game. Or having a list of all scenes with a character would be great.

Thanks

## AI Usage Disclosure

Some AI was used for coding. No AI art was used. This README, at time of writing, was entirely hand typed by me. Some UI strings in the app where AI generated as part of generating the UI elementents but carefully checked and sometimes altered

## Credits

Of course, big thanks to Nicolas G. Cid Delgado for creating the game, as well as all the contributors like composers, platesters, and anyone involved.

Thanks to Miss Katmandu on discord for creating the very comprehensive map this is based on. The idea of using multiple trees to disentangle the connections and allow including everyone including those only indirectly mentioned in the game.

Thanks to the discord community for help finding the more obscure characters and connections.
