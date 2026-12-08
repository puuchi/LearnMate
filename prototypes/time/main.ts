import { createApp } from 'vue'
import TimePrototype from './TimePrototype.vue'
import './style.css'

createApp(TimePrototype, {
  layout: document.body.dataset.layout === 'day' ? 'day' : 'week',
}).mount('#prototype')
