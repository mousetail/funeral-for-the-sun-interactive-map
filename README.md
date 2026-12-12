# Funeral for the Sun Interactive Map

A interactive map for the game [Funeral for the Sun](https://store.steampowered.com/app/4088360).

This project is built using `vite`.

All the details and relationships are stored in [family.yaml](./family.yaml). The file defines each character, their portraints, their alternate names, and their order determines how they are positioned on the grid.

### Trees

A tree is an entirely independent group of people. They are a way to keep this from devolving into a unreadable tangled mess of connections. Connections are only drawn between people in the same tree, and people can appear in multiple trees if appropriate. (eg. Oscar appears in both the Acosta and the Solanor tree)

### People

A person has an id (user to reference them in connections), one or more names, what trees they appear in, and a generation number (which determined which column they appear in). In this document we order them by generation. Within a generation, we the order determined how they appear ordered in each tree, so we pick an order for visual appeal (eg. couples should appear together or the lines between them will intersect other people).

The ID of a person is typically `first-last`. In some cases, I had to add some extra things to disambiguate (franco solanor, jose acosta, etc.). There are a few leftover from the original version the AI did that use only a first name. Sometimes I'm just inconsistent.

There are also bridges. They appear in the list of people but just exist to route connections through. For example, for Aural Vascencelos whose parents are many generations before her. In this case, we juse junctions to be able to finely control and reserve space for this line to go. You can recognize them because they have no name and no photos.

### Connections

Last part of the file is connections. These are the traditional parent (unidirectional), lover, marriage, adoption, and ancestor. Some conections that the game strongly hints at but the machicacs do not confirm are in there as well.

Currently, connections are vaguely organized by family. Which is how the AI originally ordered them when it completely misunderstood what I meant by "trees". This is fixed now but for now the connections are still organized accordingly.

# Images

The images have been extracted from the game pack. The version on github I have blurred the images waiting on Nico's permission, but if you download you can use your own unblurred images.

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
