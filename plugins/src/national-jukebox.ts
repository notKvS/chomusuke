// National Jukebox: the Library of Congress's early 78 rpm recordings (about 1900–1925), mirrored on the Internet
// Archive. Its items sit in the general 78rpm collection, so they are picked by the subject tag every one carries.
import { archiveCollection } from './lib/archive-collection'

export default archiveCollection({
  scope: 'subject:("national jukebox")',
  categories: {
    week: ['*:*', 'week desc'],
    popular: ['subject:("popular music")', 'downloads desc'],
    ragtime: ['subject:(ragtime OR jazz)', 'downloads desc'],
    opera: ['subject:(opera OR classical)', 'downloads desc'],
    comedy: ['subject:(comedy OR humor OR humorous)', 'downloads desc']
  }
})
