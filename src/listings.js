export const initialListings = [
  {
    id: 1,
    ownerId: 'demo-user',
    sellerName: 'Rahul Sharma',
    sellerPhone: '+91 98765 43210',
    title: 'iPhone 14 Pro Max - 256GB Unlocked',
    price: 82000,
    category: 'Mobiles',
    location: 'Mumbai, Bandra West',
    condition: 'Like New',
    status: 'active',
    postedAt: '2 hours ago',
    badge: 'Featured',
    description: 'Clean condition, 94% battery health, box and original cable included.',
    color: '#e0f2fe',
  },
  {
    id: 2,
    ownerId: 'seller-2',
    sellerName: 'Amit Verma',
    sellerPhone: '+91 98111 22334',
    title: 'Honda City ZX 2021 - First Owner',
    price: 1085000,
    category: 'Vehicles',
    location: 'Delhi, South Extension',
    condition: 'Used',
    status: 'active',
    postedAt: '4 hours ago',
    badge: 'Featured',
    description: 'Original paint, 38,000 km driven, complete authorised service history.',
    color: '#fef3c7',
  },
  {
    id: 3,
    ownerId: 'demo-user',
    sellerName: 'Rahul Sharma',
    sellerPhone: '+91 98765 43210',
    title: 'MacBook Pro M2 14-inch (16GB / 512GB)',
    price: 118000,
    category: 'Electronics',
    location: 'Bengaluru, Koramangala',
    condition: 'Like New',
    status: 'active',
    postedAt: 'Yesterday',
    badge: '',
    description: 'Like new condition, cycle count 28, comes with original MagSafe charger.',
    color: '#ede9fe',
  },
  {
    id: 4,
    ownerId: 'seller-3',
    sellerName: 'Sneha Kulkarni',
    sellerPhone: '+91 98220 55667',
    title: 'Modern 6-Seater Solid Teak Dining Table',
    price: 34000,
    category: 'Furniture',
    location: 'Pune, Kothrud',
    condition: 'Used',
    status: 'active',
    postedAt: '1 day ago',
    badge: '',
    description: 'Teak wood dining table with cushioned chairs, barely used.',
    color: '#dcfce7',
  },
  {
    id: 5,
    ownerId: 'seller-4',
    sellerName: 'Karthik Reddy',
    sellerPhone: '+91 98490 77889',
    title: 'Royal Enfield Classic 350 2023 Signals',
    price: 185000,
    category: 'Bikes',
    location: 'Hyderabad, Madhapur',
    condition: 'Like New',
    status: 'active',
    postedAt: '2 days ago',
    badge: '',
    description: 'TS registered, 6,500 km driven, scratchless condition with insurance.',
    color: '#fee2e2',
  },
  {
    id: 6,
    ownerId: 'seller-5',
    sellerName: 'Priya Nair',
    sellerPhone: '+91 98400 11223',
    title: '3 BHK Furnished Flat for Rent',
    price: 42000,
    category: 'Property',
    location: 'Chennai, Adyar',
    condition: 'New',
    status: 'active',
    postedAt: '3 days ago',
    badge: 'Featured',
    description: '3 bedrooms with attached baths, modular kitchen, covered car parking.',
    color: '#f3e8ff',
  },
];

const CATEGORY_COLORS = {
  Mobiles: '#e0f2fe',
  Vehicles: '#fef3c7',
  Electronics: '#ede9fe',
  Furniture: '#dcfce7',
  Bikes: '#fee2e2',
  Property: '#f3e8ff',
};

export function getCategoryColor(category) {
  return CATEGORY_COLORS[category] || '#e2e8f0';
}

export function filterListings(
  listings,
  { category = '', query = '', location = '', ownerId = '', status = '', approvalStatus = '' } = {},
) {
  const normalizedCategory = category.trim().toLowerCase();
  const normalizedQuery = query.trim().toLowerCase();
  const normalizedLocation = location.trim().toLowerCase();
  const normalizedOwnerId = ownerId.trim();
  const normalizedStatus = status.trim().toLowerCase();
  const normalizedApprovalStatus = approvalStatus.trim().toLowerCase();

  return listings.filter((item) => {
    const matchesCategory =
      !normalizedCategory ||
      normalizedCategory === 'all' ||
      item.category.toLowerCase() === normalizedCategory;

    const matchesLocation =
      !normalizedLocation ||
      item.location.toLowerCase().includes(normalizedLocation);

    const matchesOwner =
      !normalizedOwnerId || item.ownerId === normalizedOwnerId;

    const matchesStatus =
      !normalizedStatus ||
      (item.status || 'active').toLowerCase() === normalizedStatus;

    const matchesApproval =
      !normalizedApprovalStatus ||
      normalizedApprovalStatus === 'all' ||
      (item.approvalStatus || 'approved').toLowerCase() === normalizedApprovalStatus;

    const matchesQuery =
      !normalizedQuery ||
      item.title.toLowerCase().includes(normalizedQuery) ||
      item.location.toLowerCase().includes(normalizedQuery) ||
      item.category.toLowerCase().includes(normalizedQuery);

    return (
      matchesCategory &&
      matchesLocation &&
      matchesOwner &&
      matchesStatus &&
      matchesApproval &&
      matchesQuery
    );
  });
}
